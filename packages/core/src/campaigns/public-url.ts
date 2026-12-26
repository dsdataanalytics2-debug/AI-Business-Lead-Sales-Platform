/** False for addresses that only open on this computer or network: a customer could not open such a link. */
export function isPublicUrl(url: string | undefined): url is string {
  if (!url || !URL.canParse(url)) return false;
  const { hostname, protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return false;
  if (hostname.startsWith('[') || !hostname.includes('.')) return false; // localhost, machine names, IPv6 literals
  if (/\.(?:local|localhost|internal|lan)$/i.test(hostname)) return false;
  const isIpv4 = /^\d+(?:\.\d+){3}$/.test(hostname);
  return !isIpv4 || !/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(hostname);
}
