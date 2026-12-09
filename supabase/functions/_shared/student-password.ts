export function generateStudentPassword() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*?";
  const max = 256 - 256 % alphabet.length;
  const bytes = new Uint8Array(16);
  for (;;) {
    let password = "";
    while (password.length < 8) {
      for (const byte of crypto.getRandomValues(bytes)) {
        if (byte >= max) continue;
        password += alphabet[byte % alphabet.length];
        if (password.length === 8) break;
      }
    }
    if (/[A-Z]/.test(password) && /[a-z]/.test(password) &&
        /[0-9]/.test(password) && /[!@#$%&*?]/.test(password)) return password;
  }
}
