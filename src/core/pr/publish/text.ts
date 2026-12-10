// A password may hold a quote or an `@`, so the user part runs to the last `@` before a `/` or a
// space.
const userPattern = /(?<scheme>[a-z][\w+.-]*:\/\/)[^/\s]*@/giu;

// The user of `<user>@<host>:<path>`, an SSH URL with no scheme, also where git prints the host and a
// `:` with no path. The host holds no `/`, so an e-mail address before a `:` loses its user too. A
// `url.` before it starts a config key.
const sshUserPattern = /(?<![^\s'"`=(<[])(?<key>(?:url\.)?)[^\s/'"`=(<[]+@(?=[^\s/:@]+:)/gu;

// A push URL may hold a token, so no output names its user part.
export const hideCredentials = (text: string): string =>
  text.replaceAll(userPattern, '$<scheme>').replaceAll(sshUserPattern, '$<key>');
