export type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRecordList = (value: unknown): value is JsonRecord[] =>
  Array.isArray(value) && value.every(isRecord);

export const unexpected = (key: string, expected: string): Error =>
  new Error(`gh returned an unexpected response: '${key}' is not ${expected}`);

export const readString = (owner: JsonRecord, key: string): string => {
  const value = owner[key];

  if (typeof value !== 'string') {
    throw unexpected(key, 'a string');
  }

  return value;
};

export const readOptionalString = (owner: JsonRecord, key: string): string | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw unexpected(key, 'a string or null');
  }

  return value;
};

export const readBoolean = (owner: JsonRecord, key: string): boolean => {
  const value = owner[key];

  if (typeof value !== 'boolean') {
    throw unexpected(key, 'a boolean');
  }

  return value;
};

export const readNumber = (owner: JsonRecord, key: string): number => {
  const value = owner[key];

  if (typeof value !== 'number') {
    throw unexpected(key, 'a number');
  }

  return value;
};

export const readOptionalNumber = (owner: JsonRecord, key: string): number | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (typeof value !== 'number') {
    throw unexpected(key, 'a number or null');
  }

  return value;
};

export const readRecord = (owner: JsonRecord, key: string): JsonRecord => {
  const value = owner[key];

  if (!isRecord(value)) {
    throw unexpected(key, 'an object');
  }

  return value;
};

export const readOptionalRecord = (owner: JsonRecord, key: string): JsonRecord | undefined => {
  const value = owner[key];

  if (value === null) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw unexpected(key, 'an object or null');
  }

  return value;
};

export const readRecordList = (owner: JsonRecord, key: string): JsonRecord[] => {
  const value = owner[key];

  if (!isRecordList(value)) {
    throw unexpected(key, 'a list of objects');
  }

  return value;
};

export const readNodes = (owner: JsonRecord, key: string): JsonRecord[] => {
  const list = readRecord(owner, key);
  const pageInfo = readRecord(list, 'pageInfo');

  if (readBoolean(pageInfo, 'hasNextPage')) {
    throw new Error(
      `gh returned more than 100 entries in '${key}', and fyr reads only the first 100`,
    );
  }

  return readRecordList(list, 'nodes');
};

export const readLatestNodes = (owner: JsonRecord, key: string): JsonRecord[] => {
  const list = readRecord(owner, key);

  return readRecordList(list, 'nodes');
};

const parseJson = (output: string): unknown => {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error('gh returned output that is not JSON');
  }
};

export const readResponse = (output: string): JsonRecord => {
  const response = parseJson(output);

  if (!isRecord(response)) {
    throw new Error('gh returned an unexpected response: the response is not an object');
  }

  return response;
};

// What `gh api --paginate --slurp` prints: one entry per page of the answer.
export const readResponsePages = (output: string): JsonRecord[] => {
  const response = parseJson(output);

  if (!isRecordList(response)) {
    throw new Error('gh returned an unexpected response: the response is not a list of objects');
  }

  return response;
};

export const readData = (output: string): JsonRecord => readRecord(readResponse(output), 'data');
