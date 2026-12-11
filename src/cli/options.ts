import type { Effect } from 'effect';

export interface ParsedCommand {
  positionals: string[];
  values: Map<string, string>;
  flags: Set<string>;
}

type ParseResult = ParsedCommand | { problem: string };

type Check = (value: string) => string | undefined;

// One that has a `missing` problem is required.
interface Positional {
  // As the usage writes it, such as `<pr>`.
  name: string;
  missing?: string;
  isRepeated?: boolean;
  check?: Check;
}

interface Option {
  name: string;
  // As the usage writes it, such as `<branch>`. An option without one is a flag.
  value?: string;
  missing?: string;
  missingValue?: string;
  check?: Check;
}

export interface OptionGroup {
  oneOf: readonly Option[];
  missing?: string;
  conflict: (second: string) => string;
}

export interface CommandSpec {
  name: string;
  positionals?: readonly Positional[];
  options?: readonly (Option | OptionGroup)[];
  // Lines that the usage puts under the command.
  notes?: readonly string[];
}

export interface Command<Context, Services> {
  spec: CommandSpec;
  // Returns the problem of a rule that the spec cannot express. It runs after every check of the
  // spec, so a spec problem is reported first.
  run: (
    parsed: ParsedCommand,
    context: Context,
  ) => Effect.Effect<number, never, Services> | { problem: string };
  // Reports an argument problem in place of the shared report, for a command that ends its output
  // with a result line or whose arguments may hold a credential.
  reportProblem?: (problem: string, usage: string) => Effect.Effect<number>;
}

const listOptions = (spec: CommandSpec): Option[] =>
  (spec.options ?? []).flatMap((entry) => ('oneOf' in entry ? entry.oneOf : [entry]));

const isGivenIn = (parsed: ParsedCommand, name: string): boolean =>
  parsed.values.has(name) || parsed.flags.has(name);

const findGroup = (spec: CommandSpec, option: Option): OptionGroup | undefined =>
  (spec.options ?? []).find(
    (entry): entry is OptionGroup => 'oneOf' in entry && entry.oneOf.includes(option),
  );

const findConflict = (spec: CommandSpec, option: Option, parsed: ParsedCommand) => {
  const group = findGroup(spec, option);

  if (group === undefined) {
    return undefined;
  }

  const hasOtherMember = group.oneOf.some(({ name }) => isGivenIn(parsed, name));

  return hasOtherMember ? group.conflict(option.name) : undefined;
};

// A value that is joined to an option, as in `--token=<value>`, can be a secret.
const hideJoinedValue = (argument: string): string => {
  const [name] = argument.split('=', 1);

  return name === argument ? argument : `${name}=...`;
};

const scanArguments = (spec: CommandSpec, commandArguments: readonly string[]): ParseResult => {
  const options = listOptions(spec);
  const parsed: ParsedCommand = { positionals: [], values: new Map(), flags: new Set() };
  let index = 0;

  while (index < commandArguments.length) {
    const argument = commandArguments[index] ?? '';

    if (isGivenIn(parsed, argument)) {
      return { problem: `${argument} was given twice` };
    }

    const option = options.find(({ name }) => name === argument);

    if (option === undefined) {
      // A command without options takes every word, so the check of its positional names a bad one.
      const isUnknownOption = options.length > 0 && argument.startsWith('-');

      if (isUnknownOption) {
        return { problem: `unknown option '${hideJoinedValue(argument)}' for ${spec.name}` };
      }

      parsed.positionals.push(argument);
      index += 1;

      continue;
    }

    const conflict = findConflict(spec, option, parsed);

    if (conflict !== undefined) {
      return { problem: conflict };
    }

    if (option.value === undefined) {
      parsed.flags.add(argument);
      index += 1;

      continue;
    }

    const value = commandArguments[index + 1];

    // A value that starts with `--` is the next option, so this option lacks its value.
    if (value === undefined || value.startsWith('--')) {
      return { problem: option.missingValue ?? `${argument} needs a value` };
    }

    parsed.values.set(argument, value);
    index += 2;
  }

  return parsed;
};

const findCountProblem = (spec: CommandSpec, words: readonly string[]): string | undefined => {
  const declared = spec.positionals ?? [];
  const notGiven = declared.slice(words.length);
  const missing = notGiven.find((positional) => positional.missing !== undefined);

  if (missing !== undefined) {
    return missing.missing;
  }

  const takesRest = declared.at(-1)?.isRepeated === true;
  const extraWord = takesRest ? undefined : words[declared.length];

  return extraWord === undefined
    ? undefined
    : `unexpected argument '${extraWord}' for ${spec.name}`;
};

const findOptionProblem = (option: Option, parsed: ParsedCommand): string | undefined => {
  const value = parsed.values.get(option.name);

  if (value !== undefined) {
    return option.check?.(value);
  }

  return parsed.flags.has(option.name) ? undefined : option.missing;
};

const findGroupProblem = (group: OptionGroup, parsed: ParsedCommand): string | undefined => {
  const given = group.oneOf.find(({ name }) => isGivenIn(parsed, name));

  return given === undefined ? group.missing : findOptionProblem(given, parsed);
};

// Walks the options in the order of the spec, so that order says which problem is reported.
const findOptionsProblem = (spec: CommandSpec, parsed: ParsedCommand): string | undefined => {
  for (const entry of spec.options ?? []) {
    const problem =
      'oneOf' in entry ? findGroupProblem(entry, parsed) : findOptionProblem(entry, parsed);

    if (problem !== undefined) {
      return problem;
    }
  }

  return undefined;
};

const findPositionalProblem = (spec: CommandSpec, words: readonly string[]): string | undefined => {
  const declared = spec.positionals ?? [];

  for (const [index, word] of words.entries()) {
    // A repeated positional is the last one, and it takes each word after it.
    const positional = declared[index] ?? declared.at(-1);
    const problem = positional?.check?.(word);

    if (problem !== undefined) {
      return problem;
    }
  }

  return undefined;
};

export const parseCommand = (
  spec: CommandSpec,
  commandArguments: readonly string[],
): ParseResult => {
  const parsed = scanArguments(spec, commandArguments);

  if ('problem' in parsed) {
    return parsed;
  }

  const problem =
    findCountProblem(spec, parsed.positionals) ??
    findOptionsProblem(spec, parsed) ??
    findPositionalProblem(spec, parsed.positionals);

  return problem === undefined ? parsed : { problem };
};

// Reads a value that the spec requires, so `parseCommand` has already refused a line without it.
export const readRequired = (value: string | undefined, name: string): string => {
  if (value === undefined) {
    throw new Error(`the spec does not require ${name}`);
  }

  return value;
};

// An option that must be given with more than blank text.
export const requireText = (name: string, value: string, problem: string): Option => ({
  name,
  value,
  missing: problem,
  check: (text) => (text.trim() === '' ? problem : undefined),
});

const writeOption = ({ name, value }: Option): string =>
  value === undefined ? name : `${name} ${value}`;

const writeUsageEntry = (entry: Option | OptionGroup): string => {
  if ('oneOf' in entry) {
    const alternatives = entry.oneOf.map(writeOption).join(' | ');

    return entry.missing === undefined ? `[${alternatives}]` : `(${alternatives})`;
  }

  const written = writeOption(entry);

  return entry.missing === undefined ? `[${written}]` : written;
};

const writeUsagePositional = ({ name, missing, isRepeated }: Positional): string => {
  const written = isRepeated === true ? `${name}...` : name;

  return missing === undefined ? `[${written}]` : written;
};

const usageWidth = 110;

const continuationIndent = '         ';

export const formatUsageLines = (spec: CommandSpec): string[] => {
  const positionals = (spec.positionals ?? []).map(writeUsagePositional);
  const options = (spec.options ?? []).map(writeUsageEntry);
  const lines: string[] = [];
  let line = `       fyr ${spec.name}`;

  for (const part of [...positionals, ...options]) {
    const joined = `${line} ${part}`;

    if (joined.length > usageWidth) {
      lines.push(line);
      line = `${continuationIndent}${part}`;
    } else {
      line = joined;
    }
  }

  const notes = (spec.notes ?? []).map((note) => `${continuationIndent}${note}`);

  return [...lines, line, ...notes];
};
