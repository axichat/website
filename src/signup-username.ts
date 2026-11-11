export const signupUsernameMinLength = 4;
export const signupUsernameMaxLength = 20;
export const signupUsernameHtmlPattern = String.raw`(?:[A-Za-z][A-Za-z0-9_\-]*(?:\.[A-Za-z0-9_\-]+)*|\+[A-Za-z0-9][A-Za-z0-9_\-]*(?:\.[A-Za-z0-9_\-]+)*)`;
export const signupUsernamePattern = new RegExp(`^(?=.{${signupUsernameMinLength},${signupUsernameMaxLength}}$)${signupUsernameHtmlPattern}(?![\\s\\S])`);
export const signupUsernameMessage = "Use 4–20 characters. Start with a letter, or + followed by a letter or number. Use ASCII letters, numbers, _ and -, with single dots between parts.";

export function normalizeSignupUsername(value: string): string {
  return signupUsernamePattern.test(value) ? value.toLowerCase() : value;
}
