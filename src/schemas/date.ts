// A day, or a day with a time. A day that does not exist is not valid.
export const dateSchema = {
  type: "string",
  anyOf: [
    { type: "string", format: "date" },
    { type: "string", format: "date-time" },
  ],
};
