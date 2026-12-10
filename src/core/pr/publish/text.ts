const userPattern = /(?<scheme>[a-z][\w+.-]*:\/\/)[^/\s'"]*@/giu;

// A push URL may hold a token, so no output names its user part.
export const hideCredentials = (text: string): string => text.replaceAll(userPattern, '$<scheme>');
