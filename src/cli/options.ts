import { Record } from 'effect';

interface OptionNames {
  values: readonly string[];
  flags: readonly string[];
  missingValue?: Readonly<Record<string, string>>;
}

interface ParsedOptions {
  positionals: string[];
  values: Map<string, string>;
  flags: Set<string>;
}

type ParseResult = ParsedOptions | { problem: string };

export const parseOptions = (
  commandArguments: readonly string[],
  names: OptionNames,
  command: string,
): ParseResult => {
  const parsed: ParsedOptions = { positionals: [], values: new Map(), flags: new Set() };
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
export const parseRequiredOptions = <Option extends string>(
  commandArguments: readonly string[],
  required: Readonly<Record<Option, string>>,
  command: string,
): { values: Record<Option, string> } | { problem: string } => {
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
    (_problem: string, option: Option) => parsed.values.get(option) ?? '',
  );

  return { values };
};
