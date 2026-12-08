// Vitest compares a tagged error by its enumerable fields, which leave out its message.
export const errorFields = (value: unknown): unknown => {
  if (!(value instanceof Error)) {
    return value;
  }

  const fields = Object.fromEntries(Object.entries(value));

  return { class: value.constructor.name, ...fields, message: value.message };
};
