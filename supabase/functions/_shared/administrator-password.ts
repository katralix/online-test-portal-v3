export const administratorPasswordRequirements =
  "Use at least 12 characters and at most 72 UTF-8 bytes, including uppercase, lowercase, a digit and a symbol.";

export function isValidAdministratorPassword(password: string): boolean {
  return password.length >= 12 && new TextEncoder().encode(password).length <= 72 &&
    /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) &&
    /[!@#$%^&*()_+={}\[\];:'"\\|<>?,./~`-]/.test(password);
}
