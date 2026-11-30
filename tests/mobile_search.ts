// Staff app search: Hindi typed on a phone keyboard finds the customer. Run: npx tsx tests/mobile_search.ts
process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://localhost"; process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test";
const { matchCustomers } = require('../src/lib/mobile');
const card = (id: number, name: string, eng: string) => ({ card: { customer_id: id, name, name_eng: eng, region_id: 1, region: '1', priority: 0 }, keys: `${name} ${eng} ${id}`.toLowerCase(), phones: [] as string[] });
const list = [card(1, 'जुगल किशोर जी मिश्रा', 'Jugal Kishor ji Mishra'), card(2, 'शांतिलाल जी शर्मा', 'Shantilal ji Sharma'), card(3, 'कमल जी सर्राफ', 'Kamal ji Sarraf'),
  card(4, 'ज़ाकिर हुसैन', 'Zakir Hussain'), card(5, 'मुरली वॉच', 'Murli Watch')];
let failed = 0;
const find = (q: string, id: number) => { const got = matchCustomers(list as any, q).map((c: any) => c.customer_id); if (got.includes(id)) console.log('ok  ', q); else { failed++; console.error('FAIL', q, 'got', got); } };
find('जुगल किशोर', 1);
find('जुगलकिशोर', 1);              // typed without the space
find('शान्तिलाल', 2);              // half न instead of the dot
find('शांतिलाल', 2);
find('शरमा', 2);                    // matra slip
find('जाकिर', 4);                   // without the nukta
find('ज़ाकिर', 4);                   // one-character ज़ from some keyboards
find('मुरली वाच', 5);               // ॉ typed as ा
find('kamal sarraf', 3);
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('mobile search: all checks passed');
