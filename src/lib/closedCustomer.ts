// A closed customer is kept with a Z in front of the name (ZVijay Kumar ji Jain, zKishore..., Zkamal ji),
// as closed regions and hawkers are. A real name that starts with Z (Zakir, Zenith, Zahoor, Zorz) has a
// small vowel after the Z and is not closed.
export function isClosedCustomer(name: any): boolean {
  const n = String(name ?? '').trim();
  return /^[zZ](?![a-z])/.test(n) || /^[zZ][b-df-hj-np-tv-z]/.test(n);
}

// Pick lists leave closed customers out, unless the search asks for them: a customer number, or text
// starting with z (an old due can still be collected from a closed customer)
export function wantsClosed(query: any): boolean {
  const q = String(query ?? '').trim();
  return /^\d+$/.test(q) || /^z/i.test(q);
}
