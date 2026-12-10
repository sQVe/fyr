import { Record } from 'effect';
import type { Effect } from 'effect';

interface OptionNames {
  values: readonly string[];
  flags: readonly string[];
  missingValue?: Readonly<Record<string, string>>;
}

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
  // Returns the problem of a rule that the spec cannot express.
  run: (
    parsed: ParsedCommand,
    context: Context,
  ) => Effect.Effect<number, never, Services> | { problem: string };
  // Wraps the report of an argument problem, for a command that ends its output with a result line.
  endProblem?: (report: Effect.Effect<number>) => Effect.Effect<number>;
}

export const parseOptions = (
  commandArguments: readonly string[],
  names: OptionNames,
  command: string,
): ParseResult => {
  const parsed: ParsedCommand = { positionals: [], values: new Map(), flags: new Set() };
  let index = 0;

  while (index < commandArguments.length) {
    const argument = commandArguments[index] ?? '';
    const isGiven = parsed.values.has(argument) || parsed.flags.has(argument);

    if (isGiven) {
      return { problem: `${argument} was given twice` };
    }

    if (names.values.includes(argument)) {
      const value = commandArguments[index + 1];

      // A value that starts with `--` is the next option, so this option lacks its value.
      if (value === undefined || value.startsWith('--')) {
        return { problem: names.missingValue?.[argument] ?? `${argument} needs a value` };
      }

      parsed.values.set(argument, value);
      index += 2;

      continue;
    }

    if (names.flags.includes(argument)) {
      parsed.flags.add(argument);
    } else if (argument.startsWith('-')) {
      return { problem: `unknown option '${argument}' for ${command}` };
    } else {
      parsed.positionals.push(argument);
    }

    index += 1;
  }

  return parsed;
};

// The message of the first required option that is missing or blank.
export const findMissingOption = (
  values: Map<string, string>,
  required: Iterable<readonly [string, string]>,
): string | undefined => {
  for (const [option, problem] of required) {
    const value = values.get(option);

    if (value === undefined || value.trim() === '') {
      return problem;
    }
  }

  return undefined;
};

// `required` maps each option to the problem that names it missing, in the order to report them.
export const parseRequiredOptions = <Name extends string>(
  commandArguments: readonly string[],
  required: Readonly<Record<Name, string>>,
  command: string,
): { values: Record<Name, string> } | { problem: string } => {
  const names = { values: Object.keys(required), flags: [] };
  const parsed = parseOptions(commandArguments, names, command);

  if ('problem' in parsed) {
    return parsed;
  }

  const [extraArgument] = parsed.positionals;

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for ${command}` };
  }

  const missingOption = findMissingOption(parsed.values, Object.entries(required));

  if (missingOption !== undefined) {
    return { problem: missingOption };
  }

  // The check above found every option, so the fallback never applies.
  const values = Record.map(
    required,
    (_problem: string, option: Name) => parsed.values.get(option) ?? '',
  );

  return { values };
};

const listOptions = (spec: CommandSpec): Option[] =>
  (spec.options ?? []).flatMap((entry) => ('oneOf' in entry ? entry.oneOf : [entry]));

const scanArguments = (spec: CommandSpec, commandArguments: readonly string[]): ParseResult => {
  const options = listOptions(spec);
  const parsed: ParsedCommand = { positionals: [], values: new Map(), flags: new Set() };
  let index = 0;

  while (index < commandArguments.length) {
    const argument = commandArguments[index] ?? '';
    const isGiven = parsed.values.has(argument) || parsed.flags.has(argument);

    if (isGiven) {
      return { problem: `${argument} was given twice` };
    }

    const option = options.find(({ name }) => name === argument);

    if (option === undefined) {
      // A command without options takes every word, so the check of its positional names a bad one.
      const isUnknownOption = options.length > 0 && argument.startsWith('-');

      if (isUnknownOption) {
        return { problem: `unknown option '${argument}' for ${spec.name}` };
      }

      parsed.positionals.push(argument);
      index += 1;

      continue;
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

const findGroupProblem = (
  group: OptionGroup,
  parsed: ParsedCommand,
  commandArguments: readonly string[],
): string | undefined => {
  const names = new Set(group.oneOf.map(({ name }) => name));

  // No value starts with `--`, so each word that is a name was given as that option.
  const [first, second] = commandArguments.filter((word) => names.has(word));

  if (first === undefined) {
    return group.missing;
  }

  if (second !== undefined) {
    return group.conflict(second);
  }

  const given = group.oneOf.find(({ name }) => name === first);

  return given === undefined ? undefined : findOptionProblem(given, parsed);
};

// Walks the options in the order of the spec, so that order says which problem is reported.
const findOptionsProblem = (
  spec: CommandSpec,
  parsed: ParsedCommand,
  commandArguments: readonly string[],
): string | undefined => {
  for (const entry of spec.options ?? []) {
    const problem =
      'oneOf' in entry
        ? findGroupProblem(entry, parsed, commandArguments)
        : findOptionProblem(entry, parsed);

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
    findOptionsProblem(spec, parsed, commandArguments) ??
    findPositionalProblem(spec, parsed.positionals);

  return problem === undefined ? parsed : { problem };
};
