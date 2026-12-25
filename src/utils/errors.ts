export const isError = (error: unknown): error is Error => {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    "message" in error
  );
};
