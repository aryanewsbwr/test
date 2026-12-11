'use client';

import React, { useState, useEffect, useMemo } from 'react';
import RetailSalePermanentForm from './RetailSalePermanentForm';
import DiscontinueForm from './DiscontinueForm';
import { useWindowActive } from '@/components/MdiWindow';
import { Users, Plus } from 'lucide-react';
import { Customer, CustomerDetail, Publication, Hawker, Region } from '@/lib/types';
import { addressWithMobile, displayPhones } from '@/lib/phoneNumbers';

// The customer's billing number is the FIRST number in the Hindi address (the old software keeps it
// there), and the phone box always shows it. A mobile number is 10 digits starting with 6, 7, 8 or 9;
// when the address's first number is not one, the phone stays empty until the number is corrected.
const FIRST_NUMBER = /(?<!\d)\d{6,}(?!\d)/;
const firstNumber = (text: any) => String(text ?? '').match(FIRST_NUMBER)?.[0] || '';
const isMobile = (n: string) => /^[6-9]\d{9}$/.test(n);
const withFirstNumber = (text: any, mobile: string) => {
  const t = String(text ?? '');
  return FIRST_NUMBER.test(t) ? t.replace(FIRST_NUMBER, mobile) : [mobile, t.trim()].filter(Boolean).join(' ');
};
// The phone box from the address: its first number when that is a mobile number, and the saved phone
// (as people read it, without the 91) when the address has no number or a wrong one. A wrong number
// in the address must not empty the box: saving would then wipe a number entered in Mobile Numbers.
const phoneFromAddress = (phone: any, hindiAdd: any) => {
  const n = firstNumber(hindiAdd);
  const saved = displayPhones(String(phone ?? ''));
  if (n && isMobile(n)) {
    // The address's number comes first; a second number saved in Mobile Numbers stays (saving the
    // customer used to drop it). A changed address number replaces the old first number.
    const list = saved.split(/[,/;]+/).map(s => s.trim()).filter(Boolean);
    return (list.includes(n) ? [n, ...list.filter(x => x !== n)] : [n, ...list.slice(1)]).join(', ');
  }
  if (!n) return saved;
  return isMobile(firstNumber(saved)) ? saved : '';
};
import { cleanOrTransliterateHindi, englishToHindiPhonetic, transliterateToHindiAsync } from '@/lib/transliteration';
import DateInput from '@/components/DateInput';

interface Props {
  isOpen?: boolean;
  onClose: () => void;
  customer?: Customer | null;
  publications?: Publication[];
  hawkers?: Hawker[];
  regions?: Region[];
  onSelectCustomer?: (customer: Customer) => void;
  onSaveCustomer?: (customer: Partial<Customer>, subs: Partial<CustomerDetail>[]) => void;
  rates?: any[];
  ratechanges?: any[];
}

const CIRCULATION_OPTIONS = ['Morning', 'Evening', 'As Per Norm'];

// Accepts what isScheduleMatch in billingEngine understands: "1-7", "2-6", "1", "1,4,7"
const DEF_DAYS_PATTERN = /^[1-7](-[1-7]|(,[1-7])*)$/;

const publicationLabel = (p: Publication) => `${p.public_name} (#${p.publica_id})`;
const hawkerKey = (name: string) => name.trim().toLowerCase();

function todayLocalIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatLegacyDate(dateStr: string | null | undefined): string {
  if (!dateStr || dateStr.trim() === '' || dateStr === 'null') return '-';
  const clean = dateStr.trim();
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(clean)) return clean;
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    const [y, m, d] = clean.split('T')[0].split('-');
    return `${d}/${m}/${y}`;
  }
  const d = new Date(clean);
  if (isNaN(d.getTime())) return clean;
  return d.toLocaleDateString('en-GB');
}

export default function CustomerForm({
  rates = [],
  ratechanges = [],
  isOpen = true,
  onClose,
  customer,
  publications = [],
  hawkers = [],
  regions = [],
  onSelectCustomer,
  onSaveCustomer
}: Props) {
  const windowActive = useWindowActive();
  // Form State
  const [selectedCustId, setSelectedCustId] = useState<number>(0);
  const [nameEng, setNameEng] = useState('');
  const [nameHindi, setNameHindi] = useState('');
  const [add1, setAdd1] = useState('');
  const [hindiAdd, setHindiAdd] = useState('');
  const [phone, setPhone] = useState('');
  const [regionId, setRegionId] = useState<number>(0);
  const [securityDeposit, setSecurityDeposit] = useState<number>(0);
  const [dueAmount, setDueAmount] = useState<number>(0);
  // Due Amt. = this year's पिछला बकाया (the Dues row), read from the server for the customer open here;
  // null while it is being read (the box waits, so nothing typed is overwritten)
  const [openingDue, setOpeningDue] = useState<number | null>(0);
  const [priority, setPriority] = useState<number>(1);
  const [isCustomerType, setIsCustomerType] = useState<boolean>(true);
  const [isSubAgentType, setIsSubAgentType] = useState<boolean>(false);
  const [isSusha05, setIsSusha05] = useState<boolean>(true);
  const [isSelf, setIsSelf] = useState<boolean>(true);
  const [isGovtSupply, setIsGovtSupply] = useState<boolean>(false);
  const [isNameHindiManual, setIsNameHindiManual] = useState(false);
  const [isAddHindiManual, setIsAddHindiManual] = useState(false);
  const nameDebounceTimer = React.useRef<NodeJS.Timeout | null>(null);
  const addDebounceTimer = React.useRef<NodeJS.Timeout | null>(null);

  // Subscriptions Table
  const [subscriptions, setSubscriptions] = useState<CustomerDetail[]>([]);
  const [subFilter, setSubFilter] = useState<'active' | 'all'>('active');
  // Second tab: Retail Sale to Permanent Customer, for the customer open here
  const [subTab, setSubTab] = useState<'subs' | 'disc' | 'retail'>('subs');
  const [isLoadingSubs, setIsLoadingSubs] = useState(false);

  // Update Paper dialog: change a running paper's qty, discount, delivery, circulation or days
  const [editSub, setEditSub] = useState<{ sno: number; qty: number; dis: number; dely: number; circulation: string; fromDay: string } | null>(null);
  const [editError, setEditError] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const runningSubs = subscriptions.filter(s => s.is_active !== false && (!s.c_date || s.c_date === '' || s.c_date === '-'));
  const pickEditSub = (sno: number) => {
    const sub = subscriptions.find(s => s.sno === sno);
    if (!sub) return;
    setEditError('');
    setEditSub({ sno: sub.sno, qty: Number(sub.qty) || 1, dis: Number(sub.dis) || 0, dely: Number(sub.dely) || 0, circulation: sub.circulation || 'Morning', fromDay: sub.from_day || '1-7' });
  };
  const openUpdatePaper = () => {
    if (!selectedCustId) { handleSave(); return; }
    if (runningSubs.length === 0) { alert('This customer has no running paper to update. Use + Insert Item to add one.'); return; }
    pickEditSub(runningSubs[0].sno);
  };
  const saveEditSub = async () => {
    if (!editSub) return;
    if (!(editSub.qty >= 1)) { setEditError('Qty must be at least 1.'); return; }
    if (editSub.dis < 0 || editSub.dis > 100) { setEditError('Discount must be between 0 and 100.'); return; }
    if (editSub.dely < 0) { setEditError('Delivery charge cannot be negative.'); return; }
    setIsSavingEdit(true);
    setEditError('');
    try {
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update', customer_id: selectedCustId, sno: editSub.sno, qty: editSub.qty, dis: editSub.dis, dely: editSub.dely, circulation: editSub.circulation, from_day: editSub.fromDay })
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Could not save the change');
      setSubscriptions(subs => subs.map(s => s.sno === editSub.sno ? { ...s, qty: editSub.qty, dis: editSub.dis, dely: editSub.dely, circulation: editSub.circulation, from_day: editSub.fromDay } : s));
      setEditSub(null);
    } catch (err: any) {
      setEditError(err.message || String(err));
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Insert Item Dialog State
  const [isInsertOpen, setIsInsertOpen] = useState(false);
  // Stopping a paper asks for the date it stopped (today unless changed: it may be entered days later)
  const [stopRow, setStopRow] = useState<{ sno: number; date: string; error: string; kind: 'temp' | 'perm'; to: string } | null>(null);
  const [isSavingSub, setIsSavingSub] = useState(false);
  const [insertError, setInsertError] = useState('');
  const [insertForm, setInsertForm] = useState({
    pubText: '',
    hawkerText: '',
    qty: 1,
    circulation: 'Morning',
    fromDay: '1-7',
    sDate: '',
    cDate: '',
    dis: 0,
    dely: 0
  });

  // Hawkers offered when inserting an item: names starting with Z are hidden for now
  const insertHawkers = useMemo(() => (
    hawkers
      .filter(h => !h.name.trim().toLowerCase().startsWith('z'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.hawker_id - b.hawker_id)
  ), [hawkers]);

  // The hawker table repeats a name once per area, so the list shows each name once
  const insertHawkerNames = useMemo(() => {
    const names = new Map<string, string>();
    insertHawkers.forEach(h => {
      if (!names.has(hawkerKey(h.name))) names.set(hawkerKey(h.name), h.name.trim());
    });
    return Array.from(names.values());
  }, [insertHawkers]);

  // Find Dialog State
  const [isFindOpen, setIsFindOpen] = useState(false);
  // Find list: the highlighted line (arrow keys), the text the shown results are for, and an Enter
  // pressed before the results for the typed text arrived
  const [findIndex, setFindIndex] = useState(0);
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [enterPending, setEnterPending] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Customer[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [status, setStatus] = useState('');

  // Sync with current customer prop
  useEffect(() => {
    if (!customer || !customer.customer_id) return;
    setSelectedCustId(customer.customer_id);
    setNameEng(customer.name_eng || '');
    setNameHindi(cleanOrTransliterateHindi(customer.name_hindi || '', customer.name_eng));
    setAdd1(customer.add1 || '');
    setHindiAdd(cleanOrTransliterateHindi(customer.hindi_add || '', customer.add1 || ''));
    setPhone(phoneFromAddress(customer.phone, customer.hindi_add));
    setRegionId(customer.region_id || regions[0]?.region_id || 1);
    setSecurityDeposit(customer.security_deposit || 0);
    setPriority(customer.priority || 1);
  }, [customer, regions]);

  // This customer's temporary stops (from - to), shown in All Subscription History
  const [tempStops, setTempStops] = useState<any[]>([]);
  const [stopsVersion, setStopsVersion] = useState(0);
  useEffect(() => {
    if (!selectedCustId) { setTempStops([]); return; }
    fetch(`/api/discontinue?customer_id=${selectedCustId}&quick=1`)
      .then(r => r.json())
      .then(d => setTempStops((d.discontinues || []).filter((x: any) => /^t/i.test(String(x.temp_perma || '')))))
      .catch(() => setTempStops([]));
  }, [selectedCustId, stopsVersion]);

  // Load Subscriptions for current customer
  useEffect(() => {
    if (!selectedCustId) return;
    setIsLoadingSubs(true);
    fetch(`/api/subscriptions?customer_id=${selectedCustId}`)
      .then(r => r.json())
      .then(data => {
        setSubscriptions(data.subscriptions || []);
      })
      .catch(() => setSubscriptions([]))
      .finally(() => setIsLoadingSubs(false));
  }, [selectedCustId]);

  // Search when typing in Find Dialog
  useEffect(() => {
    if (!isFindOpen) return;
    const timer = setTimeout(() => {
      setIsSearching(true);
      const asked = searchQuery;
      fetch(`/api/customers?search=${encodeURIComponent(asked)}&page=1&limit=50&order=desc`)
        .then(r => r.json())
        .then(data => {
          // A customer number typed exactly comes first, so Enter opens that customer
          const list: Customer[] = data.customers || [];
          const exact = list.filter(c => String(c.customer_id) === asked.trim());
          setSearchResults([...exact, ...list.filter(c => String(c.customer_id) !== asked.trim())]);
          setResultsFor(asked);
          setFindIndex(0);
        })
        .catch(() => setSearchResults([]))
        .finally(() => setIsSearching(false));
    }, 200);
    return () => clearTimeout(timer);
  }, [searchQuery, isFindOpen]);

  // Enter was pressed before the results came: open the first customer as soon as they do
  useEffect(() => {
    if (!enterPending || isSearching || resultsFor !== searchQuery) return;
    setEnterPending(false);
    if (searchResults[0]) handleSelectFoundCustomer(searchResults[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterPending, isSearching, resultsFor, searchQuery, searchResults]);

  const handleCancel = () => {
    setSelectedCustId(0);
    setNameEng('');
    setNameHindi('');
    setAdd1('');
    setHindiAdd('');
    setPhone('');
    setRegionId(0);
    setSecurityDeposit(0);
    setDueAmount(0);
    setPriority(1);
    setSubscriptions([]);
    setStatus('');
    setIsCustomerType(true);
    setIsSubAgentType(false);
    setIsSelf(true);
    setIsGovtSupply(false);
    setSearchQuery('');
    setIsFindOpen(false);
  };

  // Keyboard shortcut handler (Alt+S, Alt+U, Alt+D, Alt+F, Alt+C, Alt+E, F1, Esc)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!windowActive.current) return; // only the window in front
      if (subTab !== 'subs') return; // the Discontinue and Retail Sale tabs handle their own keys
      // Esc goes back one step: closes a pop-up; from a customer back to the Find list (with the
      // same search); from the Find list to the empty form; only then closes Customer Info
      if (e.key === 'Escape') {
        e.preventDefault();
        if (stopRow) setStopRow(null);
        else if (isInsertOpen) setIsInsertOpen(false);
        else if (isFindOpen) setIsFindOpen(false);
        else if (selectedCustId) {
          const search = searchQuery;
          handleCancel();
          setSearchQuery(search);
          setIsFindOpen(true);
        }
        else onClose();
        return;
      }
      if (isInsertOpen) return;
      if (e.key === 'F1') {
        e.preventDefault();
        handleOpenInsertDialog();
        return;
      }
      if (e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 's' || key === 'u') {
          e.preventDefault();
          handleSave();
        } else if (key === 'd') {
          e.preventDefault();
          handleDeleteCustomer();
        } else if (key === 'f') {
          e.preventDefault();
          setIsFindOpen(true);
        } else if (key === 'c') {
          e.preventDefault();
          handleCancel();
        } else if (key === 'e') {
          e.preventDefault();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, subTab, isFindOpen, isInsertOpen, stopRow, searchQuery, nameEng, nameHindi, add1, hindiAdd, phone, regionId, securityDeposit, dueAmount, priority, selectedCustId, subscriptions]);

  // The old balance of the customer open here, from its Dues row
  useEffect(() => {
    if (!selectedCustId) { setOpeningDue(0); return; }
    let live = true;
    setOpeningDue(null);
    fetch(`/api/customers?opening_due=${selectedCustId}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (!live) return; const v = Number(d.opening_due) || 0; setOpeningDue(v); setDueAmount(v); })
      .catch(() => { if (live) { setOpeningDue(0); setStatus('पिछला बकाया नहीं पढ़ा गया — फिर से खोलें'); } });
    return () => { live = false; };
  }, [selectedCustId]);

  if (!isOpen) return null;

  const handleSelectFoundCustomer = (cust: Customer) => {
    setSelectedCustId(cust.customer_id);
    setNameEng(cust.name_eng || '');
    setNameHindi(cleanOrTransliterateHindi(cust.name_hindi || '', cust.name_eng));
    setAdd1(cust.add1 || '');
    setHindiAdd(cleanOrTransliterateHindi(cust.hindi_add || '', cust.add1 || ''));
    setPhone(phoneFromAddress(cust.phone, cust.hindi_add));
    setRegionId(cust.region_id || 1);
    setSecurityDeposit(cust.security_deposit || 0);
    if (cust.customer_id === selectedCustId && openingDue !== null) setDueAmount(openingDue); // else read below by customer id
    setPriority(cust.priority || 1);
    if (onSelectCustomer) onSelectCustomer(cust);
    setIsFindOpen(false);
  };

  // Enter in the Find box: open the highlighted customer (the first unless arrows moved it).
  // When the results for what was just typed have not come yet, open the first once they do.
  const handleFindKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setFindIndex(i => Math.min(i + 1, Math.max(searchResults.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setFindIndex(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (resultsFor === searchQuery && !isSearching) { if (searchResults[findIndex]) handleSelectFoundCustomer(searchResults[findIndex]); }
      else setEnterPending(true);
    }
  };

  const handleNameEngChange = (val: string) => {
    setNameEng(val);
    if (!isNameHindiManual) {
      if (nameDebounceTimer.current) clearTimeout(nameDebounceTimer.current);
      nameDebounceTimer.current = setTimeout(async () => {
        if (!val.trim()) {
          setNameHindi('');
          nameDebounceTimer.current = null;
          return;
        }
        const converted = await transliterateToHindiAsync(val);
        setNameHindi(converted);
        nameDebounceTimer.current = null; // done: Save need not wait
      }, 300);
    }
  };

  const handleAdd1Change = (val: string) => {
    setAdd1(val);
    if (!isAddHindiManual) {
      if (addDebounceTimer.current) clearTimeout(addDebounceTimer.current);
      addDebounceTimer.current = setTimeout(async () => {
        if (!val.trim()) {
          setHindiAdd('');
          return;
        }
        const converted = await transliterateToHindiAsync(val);
        setHindiAdd(converted);
      }, 300);
    }
  };

  const handleHindiFieldKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>, field: 'name' | 'add') => {
    if (e.key === ' ' || e.key === 'Enter') {
      const currentText = field === 'name' ? nameHindi : hindiAdd;
      const tokens = currentText.split(/(\s+)/);
      const lastToken = tokens[tokens.length - 1];
      if (lastToken && /[a-zA-Z]/.test(lastToken)) {
        e.preventDefault();
        const converted = await transliterateToHindiAsync(lastToken);
        tokens[tokens.length - 1] = converted + (e.key === ' ' ? ' ' : '');
        const updated = tokens.join('');
        if (field === 'name') {
          setNameHindi(updated);
          setIsNameHindiManual(true);
        } else {
          setHindiAdd(updated);
          setIsAddHindiManual(true);
        }
      }
    }
  };

  const handleOpenInsertDialog = () => {
    if (!selectedCustId) {
      setStatus('Please save or find a customer first, then insert the item.');
      setTimeout(() => setStatus(''), 3500);
      return;
    }
    // A customer's papers usually come through one hawker, so start from their current one
    const currentSub = subscriptions.find(s => s.is_active !== false && s.hawker_id);
    const currentHawker = insertHawkers.find(h => h.hawker_id === currentSub?.hawker_id);
    setInsertForm({
      pubText: '',
      hawkerText: currentHawker ? currentHawker.name.trim() : '',
      qty: 1,
      circulation: 'Morning',
      fromDay: '1-7',
      sDate: todayLocalIso(),
      cDate: '',
      dis: 0,
      dely: 0
    });
    setInsertError('');
    setIsInsertOpen(true);
  };

  const handleInsertPubChange = (val: string) => {
    const pub = publications.find(p => publicationLabel(p) === val);
    setInsertForm(f => ({
      ...f,
      pubText: val,
      circulation: pub?.circulation && CIRCULATION_OPTIONS.includes(pub.circulation) ? pub.circulation : f.circulation
    }));
  };

  // Keep the id this customer already uses for the hawker, otherwise take the busiest one
  const resolveHawkerId = async (matches: Hawker[]): Promise<number> => {
    const usesMatch = (s: CustomerDetail) => matches.some(h => h.hawker_id === s.hawker_id);
    const existing = subscriptions.find(s => s.is_active !== false && usesMatch(s)) || subscriptions.find(usesMatch);
    if (existing?.hawker_id) return existing.hawker_id;
    if (matches.length === 1) return matches[0].hawker_id;

    const res = await fetch(`/api/hawkers?busiest_of=${matches.map(h => h.hawker_id).join(',')}`);
    const data = await res.json();
    if (!res.ok || !data.hawker_id) throw new Error(data.error || 'Could not find the hawker.');
    return data.hawker_id;
  };

  const handleInsertSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingSub) return;

    const pub = publications.find(p => publicationLabel(p) === insertForm.pubText);
    const hawkerMatches = insertHawkers.filter(h => hawkerKey(h.name) === hawkerKey(insertForm.hawkerText));
    const fromDay = insertForm.fromDay.trim();

    let error = '';
    if (!pub) error = 'Please choose a publication from the list.';
    else if (hawkerMatches.length === 0) error = 'Please choose a hawker from the list.';
    else if (!(insertForm.qty >= 1)) error = 'Qty must be at least 1.';
    else if (!DEF_DAYS_PATTERN.test(fromDay)) error = 'Def.Days must look like 1-7, 2-6, 1 or 1,4,7.';
    else if (!insertForm.sDate) error = 'Please enter the start date.';
    else if (insertForm.cDate && insertForm.cDate < insertForm.sDate) error = 'Close date cannot be before the start date.';
    else if (insertForm.dis < 0 || insertForm.dis > 100) error = 'Discount must be between 0 and 100.';
    else if (insertForm.dely < 0) error = 'Delivery charge cannot be negative.';
    if (error || !pub) {
      setInsertError(error);
      return;
    }

    const alreadyActive = subscriptions.some(s => s.publica_id === pub.publica_id && s.is_active !== false);
    if (alreadyActive && !window.confirm(`${pub.public_name} is already active for this customer. Add it again?`)) return;

    setIsSavingSub(true);
    setInsertError('');
    try {
      const hawkerId = await resolveHawkerId(hawkerMatches);
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: selectedCustId,
          publica_id: pub.publica_id,
          hawker_id: hawkerId,
          qty: insertForm.qty,
          circulation: insertForm.circulation,
          s_date: insertForm.sDate,
          c_date: insertForm.cDate || null,
          from_day: fromDay,
          dis: insertForm.dis,
          dely: insertForm.dely
        })
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Could not save the item.');

      const newSub: CustomerDetail = {
        sno: data.subscription?.sno,
        line_no: data.subscription?.line_no,
        customer_id: selectedCustId,
        publica_id: pub.publica_id,
        publication_name: pub.public_name,
        hawker_id: hawkerId,
        hawker_name: hawkerMatches[0].name.trim(),
        qty: insertForm.qty,
        circulation: insertForm.circulation,
        s_date: insertForm.sDate,
        c_date: insertForm.cDate || null,
        from_day: fromDay,
        dely: insertForm.dely,
        dis: insertForm.dis,
        is_active: !insertForm.cDate
      };
      setSubscriptions(prev => [...prev, newSub]);
      setIsInsertOpen(false);
      setStatus(`${pub.public_name} added to this customer.`);
      setTimeout(() => setStatus(''), 3500);
    } catch (err: any) {
      setInsertError(`Error saving item: ${err.message || err}`);
    } finally {
      setIsSavingSub(false);
    }
  };

  const handleDeleteSubscriptionRow = async (sno: number) => {
    const targetSub = subscriptions.find(s => s.sno === sno);
    if (!targetSub) return;
    const pubName = targetSub.publication_name || `Pub #${targetSub.publica_id}`;
    if (!window.confirm(`Delete ${pubName} from this customer? This removes the row permanently. Use बंद करें to stop delivery instead.`)) return;

    try {
      const res = await fetch(`/api/subscriptions?customer_id=${selectedCustId}&sno=${sno}&publica_id=${targetSub.publica_id || ''}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Delete failed');
      setSubscriptions(subscriptions.filter(s => s.sno !== sno));
    } catch (err: any) {
      setStatus(`Error deleting item: ${err.message || err}`);
      setTimeout(() => setStatus(''), 3500);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!selectedCustId) {
      setStatus('Please select or find a customer first to delete.');
      setTimeout(() => setStatus(''), 3000);
      return;
    }
    if (window.confirm(`Are you sure you want to delete Customer #${selectedCustId} (${nameEng})?`)) {
      try {
        const res = await fetch(`/api/customers?customer_id=${selectedCustId}`, {
          method: 'DELETE'
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);

        setStatus(`Customer #${selectedCustId} deleted successfully.`);
        handleCancel();
      } catch (err: any) {
        setStatus(`Error deleting customer: ${err.message}`);
      }
      setTimeout(() => setStatus(''), 3000);
    }
  };

  // A start date as yyyy-mm-dd, whether it is kept as yyyy-mm-dd or dd/mm/yyyy
  const isoDate = (v: any) => {
    const t = String(v ?? '').trim().split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    const x = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    return x ? `${x[3]}-${x[2].padStart(2, '0')}-${x[1].padStart(2, '0')}` : '';
  };

  // Stop button: ask for the date first
  const askStopDate = (sno: number) => {
    const t = new Date(); t.setDate(t.getDate() + 2);
    const to = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    setStopRow({ sno, date: todayLocalIso(), error: '', kind: 'temp', to });
  };
  const confirmStopDate = () => {
    if (!stopRow) return;
    const sub = subscriptions.find(x => x.sno === stopRow.sno);
    const start = isoDate(sub?.s_date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(stopRow.date)) { setStopRow({ ...stopRow, error: 'तारीख डालें।' }); return; }
    if (start && stopRow.date < start) { setStopRow({ ...stopRow, error: `बंद की तारीख शुरू की तारीख (${start.split('-').reverse().join('/')}) से पहले नहीं हो सकती।` }); return; }
    // Temporary: the paper stops from - to and starts again by itself (like Transaction > Discontinue)
    if (stopRow.kind === 'temp') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(stopRow.to)) { setStopRow({ ...stopRow, error: 'कब तक बंद — तारीख डालें।' }); return; }
      if (stopRow.to < stopRow.date) { setStopRow({ ...stopRow, error: '"तक" की तारीख "से" से पहले नहीं हो सकती।' }); return; }
      const { sno, date, to } = stopRow;
      setStopRow(null);
      saveTemporaryStop(sno, date, to);
      return;
    }
    if (stopRow.date > todayLocalIso()) { setStopRow({ ...stopRow, error: 'आगे की तारीख नहीं — अखबार बंद होने के दिन ही डालें।' }); return; }
    const { sno, date } = stopRow;
    setStopRow(null);
    handleDiscontinueSubscriptionRow(sno, date);
  };

  const saveTemporaryStop = async (sno: number, fromIso: string, toIso: string) => {
    const sub = subscriptions.find(x => x.sno === sno);
    if (!sub) return;
    const show = (d: string) => d.split('-').reverse().join('/');
    try {
      const res = await fetch('/api/discontinue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: selectedCustId, publica_id: sub.publica_id || (sub as any).publication_id, temp_perma: 'Temporary', temp_from: fromIso, temp_to: toIso })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || 'सेव नहीं हुआ');
      setStatus(`✓ ${sub.publication_name || 'अखबार'} ${show(fromIso)} से ${show(toIso)} तक बंद (अस्थाई) — उसके बाद अपने आप चालू।`);
      setStopsVersion(v => v + 1);
    } catch (err: any) {
      setStatus(`Error: अस्थाई बंद सेव नहीं हुआ — ${err.message || err}`);
    }
    setTimeout(() => setStatus(''), 6000);
  };

  const handleDiscontinueSubscriptionRow = async (sno: number, stopIso: string) => {
    const [y, m, d] = stopIso.split('-');
    const formattedToday = `${d}/${m}/${y}`;

    // Post to API
    const targetSub = subscriptions.find(s => s.sno === sno);
    if (!targetSub) return;
    try {
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'discontinue',
          customer_id: selectedCustId,
          publica_id: targetSub.publica_id || (targetSub as any).publication_id,
          sno,
          c_date: `${y}-${m}-${d}`
        })
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Discontinue failed');

      setSubscriptions(subscriptions.map(s => {
        if (s.sno === sno) {
          return {
            ...s,
            c_date: formattedToday,
            is_active: false
          };
        }
        return s;
      }));
    } catch (err: any) {
      setStatus(`Error stopping item: ${err.message || err}`);
      setTimeout(() => setStatus(''), 3500);
    }
  };

  // Restarting a stopped paper starts a NEW line from today (date can be changed) with the same
  // paper, hawker, copies and days. The stopped line stays as it was, so its old start and close
  // dates remain in the history and are not billed again.
  const handleReactivateSubscriptionRow = (sno: number) => {
    const sub = subscriptions.find(s => s.sno === sno);
    if (!sub) return;
    if (!selectedCustId) {
      setStatus('Please find the customer first.');
      setTimeout(() => setStatus(''), 3500);
      return;
    }
    const pub = publications.find(p => p.publica_id === sub.publica_id);
    const hawker = insertHawkers.find(h => h.hawker_id === sub.hawker_id);
    setInsertForm({
      pubText: pub ? publicationLabel(pub) : '',
      hawkerText: hawker ? hawker.name.trim() : '',
      qty: Number(sub.qty) || 1,
      circulation: sub.circulation && CIRCULATION_OPTIONS.includes(sub.circulation) ? sub.circulation : 'Morning',
      fromDay: String(sub.from_day || '1-7'),
      sDate: todayLocalIso(),
      cDate: '',
      dis: Number(sub.dis) || 0,
      dely: Number(sub.dely) || 0
    });
    setInsertError(hawker ? '' : 'पुराना हॉकर अब लिस्ट में नहीं है — हॉकर चुनें।');
    setIsInsertOpen(true);
  };

  const handleSave = async () => {
    if (!nameEng.trim()) {
      setStatus('Error: Customer English Name is required.');
      return;
    }
    // The Hindi name follows the English one a moment after typing. Saved straight after an edit, the old
    // Hindi name went in ("व्हाट्सप्प सैंपल तवो" for "Whatsapp Sample"), so Save finishes it first.
    let hindiName = nameHindi;
    if (!isNameHindiManual && nameDebounceTimer.current) {
      clearTimeout(nameDebounceTimer.current);
      nameDebounceTimer.current = null;
      hindiName = nameEng.trim() ? await transliterateToHindiAsync(nameEng) : '';
      setNameHindi(hindiName);
    }
    // पिछला बकाया changed: asked first, as it changes what the customer owes
    const dueTyped = Math.round((Number(dueAmount) || 0) * 100) / 100;
    if (openingDue === null) { setStatus('पिछला बकाया पढ़ा जा रहा है, एक पल रुकें…'); return; }
    const dueChanged = Math.abs(dueTyped - openingDue) >= 0.005;
    if (dueChanged && !window.confirm(`पिछला बकाया ${openingDue.toFixed(2)} → ${dueTyped.toFixed(2)} सेव करें?

यह इस साल का पुराना बकाया है: रसीद, बिल और रिपोर्ट में दिखेगा।`)) return;
    const updatedCust: Partial<Customer> & { opening_due?: number } = {
      ...(dueChanged ? { opening_due: dueTyped } : {}),
      customer_id: selectedCustId,
      name_eng: nameEng,
      name_hindi: hindiName,
      add1,
      // A valid phone goes into the address too when the address's number is wrong or missing,
      // so the address and the phone box always agree (a 6-digit PIN code is never touched)
      hindi_add: isMobile(firstNumber(phone)) ? addressWithMobile(hindiAdd, firstNumber(phone)) : hindiAdd,
      phone,
      region_id: regionId,
      security_deposit: Number(securityDeposit),
      dueamount: Number(dueAmount),
      priority: Number(priority)
    };

    setStatus(`Saving customer #${selectedCustId || '(new)'}...`);
    try {
      // Save directly to backend API (Supabase)
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedCust)
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);

      const savedCust = data.customer || updatedCust;
      if (dueChanged) setOpeningDue(dueTyped);
      // The address may have got the phone number on saving: show it as saved
      if (updatedCust.hindi_add !== hindiAdd) setHindiAdd(String(updatedCust.hindi_add ?? ''));
      if (savedCust.customer_id) {
        setSelectedCustId(savedCust.customer_id);
      }

      // Prepend to search results so it is immediately visible in the find list
      setSearchResults(prev => [savedCust, ...prev.filter(c => c.customer_id !== savedCust.customer_id)]);

      if (onSaveCustomer) {
        onSaveCustomer(savedCust, subscriptions);
      }
      setStatus(`Customer #${savedCust.customer_id} - ${savedCust.name_eng} saved successfully!`);
    } catch (e: any) {
      console.warn('API save error:', e);
      setStatus(`Error saving customer: ${e.message || e}`);
    }
    setTimeout(() => setStatus(''), 3500);
  };

  return (
    <div className="d2-window w-full max-w-4xl max-h-[calc(100vh-60px)] sm:max-h-[calc(100vh-70px)] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl font-tahoma flex flex-col relative select-none overflow-hidden my-auto shrink-0">

      {/* Titlebar */}
      <div className="d2-title bg-linear-to-r from-[#0A246A] to-[#A6CAF0] text-white px-2 py-0.5 flex items-center justify-between font-bold text-xs shrink-0">
        <div className="flex items-center gap-1.5">
          <Users className="w-3.5 h-3.5 text-yellow-300" />
          <span>Customer Info - [Customer ID: #{selectedCustId}]</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onClose} className="w-4 h-4 bg-[#ECE9D8] text-black font-bold text-[10px] flex items-center justify-center border border-black hover:bg-red-600 hover:text-white cursor-pointer">✕</button>
        </div>
      </div>

      {/* Main Body matching screenshot_05.jpg */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs min-h-0">
        {/* Tabs: 1 Customer, 2 Customer Discontinue, 3 Retail Sale to Permanent Customer (for the customer open here) */}
        <div className="flex items-end gap-1 border-b-2 border-[#0A246A] -mx-1 px-1">
          {([['subs', '👤 Customer (ग्राहक)'], ['disc', '⏸ Customer Discontinue (बंद)'], ['retail', '🛒 Retail Sale (रिटेल सेल)']] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setSubTab(key)}
              className={`px-4 py-1 text-xs font-bold border border-b-0 rounded-t cursor-pointer ${subTab === key ? 'bg-[#0A246A] text-white border-[#0A246A]' : 'bg-[#ECE9D8] text-slate-700 border-slate-400 hover:bg-white'}`}>
              {label}
            </button>
          ))}
          {subTab !== 'subs' && selectedCustId ? <span className="ml-auto pb-1 font-bold text-[#0A246A]">#{selectedCustId} {nameHindi || nameEng}</span> : null}
        </div>

        {/* Their own customer search: the customer open here is only where they start, and choosing
            another customer there leaves the Customer tab as it is */}
        {subTab === 'disc' && (
          <DiscontinueForm
            embedded
            onClose={() => setSubTab('subs')}
            publications={publications}
            initialCustomer={selectedCustId ? ({ customer_id: selectedCustId, name_eng: nameEng, name_hindi: nameHindi, region_id: regionId } as any) : null}
          />
        )}

        {subTab === 'retail' && (
          <RetailSalePermanentForm
            embedded
            isOpen={subTab === 'retail'}
            onClose={() => setSubTab('subs')}
            publications={publications}
            rates={rates}
            ratechanges={ratechanges}
            customers={[]}
            initialCustomer={selectedCustId ? ({ customer_id: selectedCustId, name_eng: nameEng, name_hindi: nameHindi, add1, hindi_add: hindiAdd, phone, region_id: regionId } as any) : null}
          />
        )}

        <div className={subTab !== 'subs' ? 'hidden' : 'space-y-2'}>

        {/* Header Title */}
        <h2 className="text-center font-black text-[#000080] text-base tracking-wider">
          Customer Info
        </h2>

        {/* 2-Column Form Fields */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start bg-pink-50/20 p-2.5 border border-pink-100 rounded-xs">

          {/* Left Column (2 Cols) */}
          <div className="md:col-span-2 space-y-2">
            <div className="flex items-center gap-2">
              <label className="w-24 font-bold text-slate-800">Name (Eng)</label>
              <input
                type="text"
                value={nameEng}
                onChange={(e) => handleNameEngChange(e.target.value)}
                placeholder="Type customer name in English..."
                className="flex-1 px-2 py-0.5 border border-[#808080] bg-white font-bold text-blue-900 shadow-inner"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 font-bold text-slate-800">Name (Hindi)</label>
              <div className="flex-1 flex gap-1">
                <input
                  type="text"
                  value={nameHindi}
                  onChange={(e) => {
                    setNameHindi(e.target.value);
                    setIsNameHindiManual(true);
                  }}
                  onKeyDown={(e) => handleHindiFieldKeyDown(e, 'name')}
                  placeholder="हिंदी नाम (ऑटो-ट्रांसलेट)..."
                  className="flex-1 px-2 py-0.5 border border-[#808080] bg-white font-bold text-indigo-900 shadow-inner"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const converted = await transliterateToHindiAsync(nameEng);
                    setNameHindi(converted);
                    setIsNameHindiManual(false);
                  }}
                  className="px-2 py-0.5 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-[10px] font-bold text-blue-900 cursor-pointer"
                  title="Translate to Hindi"
                >
                  अ/A
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 font-bold text-slate-800">Address</label>
              <input
                type="text"
                value={add1}
                onChange={(e) => handleAdd1Change(e.target.value)}
                placeholder="Type address in English..."
                className="flex-1 px-2 py-0.5 border border-[#808080] bg-white shadow-inner"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 font-bold text-slate-800">Add. (Hindi)</label>
              <div className="flex-1 flex gap-1">
                <input
                  type="text"
                  value={hindiAdd}
                  onChange={(e) => {
                    const value = e.target.value;
                    setHindiAdd(value);
                    setIsAddHindiManual(true);
                    // A number changed in the address changes the phone too
                    setPhone(phoneFromAddress(phone, value));
                  }}
                  onKeyDown={(e) => handleHindiFieldKeyDown(e, 'add')}
                  placeholder="हिंदी पता..."
                  className="flex-1 px-2 py-0.5 border border-[#808080] bg-white shadow-inner"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const converted = await transliterateToHindiAsync(add1);
                    setHindiAdd(converted);
                    setIsAddHindiManual(false);
                  }}
                  className="px-2 py-0.5 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-[10px] font-bold text-blue-900 cursor-pointer"
                  title="Translate to Hindi"
                >
                  अ/A
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 font-bold text-slate-800">Region</label>
              <select
                value={regionId || ''}
                onChange={(e) => setRegionId(Number(e.target.value) || 0)}
                className="flex-1 px-2 py-0.5 border border-[#808080] bg-white font-bold text-slate-800"
              >
                <option value="">-- Select Region --</option>
                {regions.map(r => (
                  <option key={r.region_id} value={r.region_id}>{r.region_name}</option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1">
                <label className="font-bold text-slate-800 text-[11px]">Security Deposit</label>
                <input
                  type="number"
                  value={securityDeposit}
                  onChange={(e) => setSecurityDeposit(Number(e.target.value))}
                  className="w-20 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold"
                />
              </div>

              <div className="flex items-center gap-1">
                <label className="font-bold text-slate-800 text-[11px]" title="पिछला बकाया: इस साल का पुराना बकाया (Dues)">Due Amt.</label>
                <input
                  type="number"
                  title="पिछला बकाया: इस साल का पुराना बकाया (Dues) — रसीद, बिल और रिपोर्ट में दिखता है"
                  disabled={openingDue === null}
                  placeholder={openingDue === null ? '…' : ''}
                  value={openingDue === null ? '' : dueAmount}
                  onChange={(e) => setDueAmount(Number(e.target.value))}
                  className="w-20 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold text-red-700"
                />
              </div>
            </div>
          </div>

          {/* Right Column (Checkboxes & Extras matching screenshot_05.jpg) */}
          <div className="space-y-2 border-l border-slate-300 pl-3">
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-1 cursor-pointer font-bold text-blue-900">
                <input type="checkbox" checked={isCustomerType} onChange={(e) => setIsCustomerType(e.target.checked)} />
                <span>Customer</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={isSubAgentType} onChange={(e) => setIsSubAgentType(e.target.checked)} />
                <span>Sub Agent</span>
              </label>
            </div>

            <div className="flex items-center gap-1 text-[11px]">
              <label className="flex items-center gap-1 cursor-pointer font-bold text-red-900">
                <input type="checkbox" checked={isSusha05} onChange={(e) => setIsSusha05(e.target.checked)} />
                <span>Susha 05</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <label className="w-14 font-bold text-slate-800">Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => {
                  const value = e.target.value;
                  setPhone(value);
                  // A number changed in the phone changes the address's first number too
                  const mobile = firstNumber(value);
                  if (isMobile(mobile) && mobile !== firstNumber(hindiAdd)) setHindiAdd(withFirstNumber(hindiAdd, mobile));
                }}
                className="flex-1 px-1.5 py-0.5 border border-[#808080] bg-white font-mono"
              />
            </div>
            {(() => {
              const addNum = firstNumber(hindiAdd);
              const phoneNum = firstNumber(phone);
              const msg = addNum && !isMobile(addNum)
                ? isMobile(phoneNum)
                  ? `पते का पहला नंबर गलत है: ${addNum} (${addNum.length} अंक) — सेव करने पर पते में ${phoneNum} लिख दिया जाएगा।`
                  : `पते का पहला नंबर गलत है: ${addNum} (${addNum.length} अंक) — मोबाइल 10 अंक का, 6/7/8/9 से शुरू। फ़ोन में सही नंबर लिखें।`
                : phone.trim() && !isMobile(phoneNum)
                  ? `फ़ोन नंबर गलत है: ${phoneNum || phone} — 10 अंक, 6/7/8/9 से शुरू होना चाहिए।`
                  : '';
              return msg ? <div className="text-[10px] font-bold text-red-700 leading-tight">{msg}</div> : null;
            })()}

            <div className="flex items-center gap-2">
              <label className="w-14 font-bold text-slate-800">Priority</label>
              <input
                type="number"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-0 flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono font-bold text-center"
              />
              {/* The customer's number, read-only (a new customer gets it on Save); both boxes share the line's width */}
              <label className="ml-1 font-bold text-slate-800 whitespace-nowrap shrink-0">Cust. ID</label>
              <input
                type="text"
                readOnly
                tabIndex={-1}
                value={selectedCustId ? String(selectedCustId) : 'नया'}
                title="ग्राहक नंबर (बदला नहीं जा सकता)"
                className="w-0 flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-[#F4F4F4] font-mono font-bold text-center text-blue-900 select-all"
              />
            </div>

            <div className="flex items-center gap-4">
              <label className="flex items-center gap-1 cursor-pointer font-bold text-emerald-900">
                <input type="checkbox" checked={isSelf} onChange={(e) => setIsSelf(e.target.checked)} />
                <span>Self</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={!isSelf} onChange={(e) => setIsSelf(!e.target.checked)} />
                <span>Other</span>
              </label>
            </div>

            <div className="flex items-center gap-1">
              <label className="flex items-center gap-1 cursor-pointer font-bold text-purple-900 text-[11px]">
                <input type="checkbox" checked={isGovtSupply} onChange={(e) => setIsGovtSupply(e.target.checked)} />
                <span>Govt Supply</span>
              </label>
            </div>
          </div>

        </div>

        {/* Subscriptions Grid matching screenshot_05.jpg */}
        <div className="space-y-1">

          {/* Subscriptions Header with Active vs All Filter Tabs */}
          <div className="flex items-center justify-between pb-0.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSubFilter('active')}
                className={`px-2.5 py-0.5 text-xs font-bold border cursor-pointer ${
                  subFilter === 'active'
                    ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                    : 'bg-[#ECE9D8] text-slate-800 border-slate-400 hover:bg-white'
                }`}
              >
                ● Active Deliveries (चालू अखबार: {subscriptions.filter(s => s.is_active !== false && (!s.c_date || s.c_date === '' || s.c_date === '-')).length})
              </button>
              <button
                type="button"
                onClick={() => setSubFilter('all')}
                className={`px-2.5 py-0.5 text-xs font-bold border cursor-pointer ${
                  subFilter === 'all'
                    ? 'bg-indigo-700 text-white border-indigo-800 shadow-xs'
                    : 'bg-[#ECE9D8] text-slate-800 border-slate-400 hover:bg-white'
                }`}
              >
                All Subscription History (सभी इतिहास: {subscriptions.length}{tempStops.length ? ` + ${tempStops.length} अस्थाई बंद` : ''})
              </button>
            </div>

            <div className="flex items-center gap-2 text-[11px] font-bold">
              <span className="text-emerald-800">
                Active: {subscriptions.filter(s => s.is_active !== false && (!s.c_date || s.c_date === '' || s.c_date === '-')).length}
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-red-800">
                Discontinued: {subscriptions.filter(s => s.is_active === false || (s.c_date && s.c_date !== '' && s.c_date !== '-')).length}
              </span>
            </div>
          </div>

          <div className="border border-[#808080] bg-white shadow-inner overflow-auto max-h-[45vh]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#ECE9D8] text-slate-900 font-bold border-b sticky top-0 text-[11px]">
                <tr>
                  <th className="p-1 border-r text-center">S No</th>
                  <th className="p-1 border-r">Item (Publication)</th>
                  <th className="p-1 border-r">Hawker</th>
                  <th className="p-1 border-r text-center">Qty</th>
                  <th className="p-1 border-r text-center">Circulation</th>
                  <th className="p-1 border-r text-center">Def.Days</th>
                  <th className="p-1 border-r text-center">St.Dt.</th>
                  <th className="p-1 border-r text-center">Cl.Dt.</th>
                  <th className="p-1 border-r text-center">Dis.</th>
                  <th className="p-1 border-r text-center">Del.</th>
                  <th className="p-1 text-center">Action</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingSubs ? (
                  <tr>
                    <td colSpan={11} className="p-4 text-center text-slate-500 font-bold">Loading subscriptions...</td>
                  </tr>
                ) : subscriptions.length > 0 ? (
                  (() => {
                    // In the old software's order: S No is its subscription number (line_no)
                    const lineOf = (s: CustomerDetail) => { const n = Number((s as any).line_no); return Number.isFinite(n) && (s as any).line_no != null ? n : Infinity; };
                    const displayed = (subFilter === 'active'
                      ? subscriptions.filter(s => s.is_active !== false && (!s.c_date || s.c_date === '' || s.c_date === '-'))
                      : subscriptions
                    ).slice().sort((a, b) => (lineOf(a) - lineOf(b)) || (Number(a.sno) - Number(b.sno)));

                    if (displayed.length === 0) {
                      return (
                        <tr>
                          <td colSpan={11} className="p-4 text-center text-slate-500 italic">
                            No active subscriptions. Switch to "All Subscription History" to view stopped papers.
                          </td>
                        </tr>
                      );
                    }

                    const subRows = displayed.map((sub, idx) => {
                      const isDiscontinued = sub.is_active === false || (sub.c_date && sub.c_date !== '' && sub.c_date !== '-');

                      return (
                        <tr
                          key={sub.sno || idx}
                          className={`border-b text-[11px] ${
                            isDiscontinued
                              ? 'bg-red-50/70 hover:bg-red-100/60 text-slate-600'
                              : 'hover:bg-emerald-50/50 text-slate-900'
                          }`}
                        >
                          <td className="p-1 border-r font-mono text-center">{(sub as any).line_no ?? idx + 1}</td>
                          <td className="p-1 border-r font-bold">
                            <div className="flex items-center gap-1.5">
                              <span className={isDiscontinued ? 'line-through text-slate-500' : 'text-blue-900'}>
                                {sub.publication_name || `Pub #${sub.publica_id}`}
                              </span>
                              {isDiscontinued && (
                                <span className="px-1 py-0.2 bg-red-100 text-red-800 border border-red-300 rounded text-[9px] font-bold">
                                  बंद / Stopped
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-1 border-r text-slate-700">{sub.hawker_name || `Hwk #${sub.hawker_id}`}</td>
                          <td className="p-1 border-r font-bold text-center font-mono">{sub.qty}</td>
                          <td className="p-1 border-r text-center">{sub.circulation || 'Morning'}</td>
                          <td className="p-1 border-r font-mono text-center">{sub.from_day || '1-7'}</td>
                          <td className="p-1 border-r font-mono text-center">{formatLegacyDate(sub.s_date)}</td>
                          <td className="p-1 border-r font-mono text-center">
                            {isDiscontinued ? (
                              <span className="font-bold text-red-700 bg-red-100/80 px-1 rounded">
                                {formatLegacyDate(sub.c_date)}
                              </span>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="p-1 border-r font-mono text-center">{sub.dis || 0}%</td>
                          <td className="p-1 border-r font-mono text-center">₹{sub.dely || 0}</td>
                          <td className="p-1 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {isDiscontinued ? (
                                <button
                                  type="button"
                                  onClick={() => handleReactivateSubscriptionRow(sub.sno)}
                                  className="px-1.5 py-0.5 bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-400 rounded text-[10px] font-bold cursor-pointer"
                                  title="Reactivate Subscription (पुनः चालू करें)"
                                >
                                  पुनः चालू
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => askStopDate(sub.sno)}
                                  className="px-1.5 py-0.5 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-400 rounded text-[10px] font-bold cursor-pointer"
                                  title="Stop Delivery / Discontinue Paper (अखबार बंद करें)"
                                >
                                  बंद करें
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteSubscriptionRow(sub.sno)}
                                className="text-red-600 hover:text-red-800 font-bold px-1"
                                title="Delete row"
                              >
                                ✕
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    });
                    // Temporary stops (from - to) in the history, newest first
                    const fmt = (d: any) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
                    const stopRows = subFilter === 'all' ? tempStops.map(t => (
                      <tr key={`temp-${t.discontinue_id}`} className="border-b text-[11px] bg-amber-50 text-amber-950">
                        <td className="p-1 border-r text-center">⏸</td>
                        <td className="p-1 border-r font-bold" colSpan={2}>
                          {t.publication_name}
                          <span className="ml-1 px-1 bg-amber-100 text-amber-900 border border-amber-400 rounded text-[9px] font-bold">अस्थाई बंद / Temporary</span>
                        </td>
                        <td className="p-1 border-r text-center" colSpan={3}>{fmt(t.temp_from)} से {fmt(t.temp_to)} तक</td>
                        <td className="p-1 border-r font-mono text-center">{fmt(t.temp_from)}</td>
                        <td className="p-1 border-r font-mono text-center">{fmt(t.temp_to)}</td>
                        <td className="p-1 text-slate-500 text-center" colSpan={3}>दर्ज: {fmt(t.entry_date)}</td>
                      </tr>
                    )) : [];
                    return [...subRows, ...stopRows];
                  })()
                ) : (
                  <tr>
                    <td colSpan={12} className="p-3 text-center text-slate-500 italic">No newspaper subscriptions for this customer. Click [+ Insert Item] to add.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Red Legacy Shortcut Notice from screenshot_05.jpg */}
          <div className="flex items-center justify-between text-[11px] px-1">
            <span className="font-bold text-[#800000]">
              Note :- Press F1 to Insert Items - Press F2 to Delete Selected Items - Press F10 to Delete Empty Grid
            </span>
            <button
              type="button"
              onClick={handleOpenInsertDialog}
              className="px-2 py-0.5 bg-blue-100 hover:bg-blue-200 border border-blue-400 text-blue-900 font-bold rounded-xs flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> + Insert Item
            </button>
          </div>
        </div>

      </div>
      </div>

      {/* Message and buttons sit below the scrolling part, so nothing shows through around them */}
      <div className="shrink-0 px-3 pb-2 bg-[#ECE9D8]">
        {status && (
          <div className={`p-1.5 font-bold text-center text-xs border ${/^Error/i.test(status) ? 'bg-red-100 text-red-800 border-red-400' : 'bg-emerald-100 text-emerald-800 border-emerald-400'}`}>
            {status}
          </div>
        )}

        {/* Bottom Buttons matching screenshot_05.jpg */}
        <div className="shrink-0 flex flex-wrap items-center justify-center gap-1.5 pt-2 border-t border-[#808080] bg-[#ECE9D8] pb-1">
          <button
            onClick={handleSave}
            className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer"
          >
            💾 <u>S</u>ave
          </button>
          <button
            onClick={openUpdatePaper}
            className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer"
          >
            ↪ <u>U</u>pdate
          </button>
          <button
            onClick={handleDeleteCustomer}
            className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer"
          >
            🗑 <u>D</u>elete
          </button>
          <button
            onClick={() => setIsFindOpen(true)}
            className="px-5 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer ring-2 ring-blue-400"
          >
            🔍 <u>F</u>ind Customer
          </button>
          <button
            onClick={handleCancel}
            title="Alt+C: Cancel and clear all customer fields to blank"
            className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer"
          >
            ✖ <u>C</u>ancel
          </button>
          <button
            onClick={onClose}
            className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold text-xs flex items-center gap-1 shadow-xs cursor-pointer"
          >
            🛑 <u>E</u>xit
          </button>
        </div>
      </div>

      {/* Update Paper Dialog */}
      {editSub && (
        <div className="absolute inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#ECE9D8] border-2 border-white shadow-2xl p-3 w-full max-w-md space-y-2 text-xs">
            <div className="bg-[#0A246A] text-white px-2 py-1 font-bold flex justify-between items-center">
              <span>Update Paper (अखबार बदलें)</span>
              <button type="button" onClick={() => setEditSub(null)} className="px-1 cursor-pointer">✕</button>
            </div>
            <label className="flex items-center gap-2 font-bold">
              <span className="w-28">Paper</span>
              <select value={editSub.sno} onChange={e => pickEditSub(Number(e.target.value))} className="flex-1 border border-[#808080] bg-white px-1 py-1">
                {runningSubs.map(s => (
                  <option key={s.sno} value={s.sno}>{s.publication_name || `Pub #${s.publica_id}`} — Qty {s.qty}, {s.hawker_name || ''}</option>
                ))}
              </select>
            </label>
            {([
              ['Qty', 'qty', 1],
              ['Discount %', 'dis', 0.01],
              ['Delivery ₹', 'dely', 0.01]
            ] as const).map(([label, key, step]) => (
              <label key={key} className="flex items-center gap-2 font-bold">
                <span className="w-28">{label}</span>
                <input type="number" step={step} min={0} value={editSub[key]}
                  onChange={e => setEditSub({ ...editSub, [key]: Number(e.target.value) })}
                  className="w-28 border border-[#808080] bg-white px-1 py-1 text-right" />
              </label>
            ))}
            <label className="flex items-center gap-2 font-bold">
              <span className="w-28">Circulation</span>
              <select value={editSub.circulation} onChange={e => setEditSub({ ...editSub, circulation: e.target.value })} className="w-28 border border-[#808080] bg-white px-1 py-1">
                <option>Morning</option>
                <option>Evening</option>
              </select>
            </label>
            <label className="flex items-center gap-2 font-bold">
              <span className="w-28">Days (1-7)</span>
              <input value={editSub.fromDay} onChange={e => setEditSub({ ...editSub, fromDay: e.target.value })} className="w-28 border border-[#808080] bg-white px-1 py-1" />
            </label>
            <p className="text-[11px] text-[#8B0000] font-bold">The change counts from the paper's start date. Generate the bill again to see it.</p>
            {editError && <div className="text-red-700 font-bold">{editError}</div>}
            <div className="flex justify-between gap-2 pt-1">
              <button type="button" onClick={() => { const sno = editSub.sno; setEditSub(null); handleDeleteSubscriptionRow(sno); }}
                className="px-3 py-1 bg-white border border-red-400 text-red-700 font-bold cursor-pointer">🗑 Delete Paper</button>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditSub(null)} className="px-3 py-1 bg-white border border-[#808080] font-bold cursor-pointer">Cancel</button>
                <button type="button" onClick={saveEditSub} disabled={isSavingEdit} className="px-3 py-1 bg-[#0A246A] text-white font-bold cursor-pointer disabled:opacity-50">{isSavingEdit ? 'Saving...' : '💾 Save Change'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Insert Item Popup Dialog */}
      {isInsertOpen && (
        <div className="absolute inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleInsertSubmit}
            className="bg-[#ECE9D8] border-2 border-white shadow-2xl p-3 w-full max-w-xl space-y-2 text-xs flex flex-col max-h-[85vh] overflow-y-auto"
          >
            <div className="d2-title bg-[#0A246A] text-white px-2 py-1 font-bold flex justify-between items-center">
              <span>Insert Item (नया अखबार जोड़ें) - Customer #{selectedCustId}</span>
              <button type="button" onClick={() => setIsInsertOpen(false)} className="text-white hover:text-red-300 font-bold">✕</button>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="insert-pub" className="w-24 font-bold text-slate-800">Item (Publication)</label>
              <input
                id="insert-pub"
                type="text"
                list="insert-pub-list"
                value={insertForm.pubText}
                onChange={(e) => handleInsertPubChange(e.target.value)}
                placeholder="Type or choose publication..."
                className="flex-1 min-w-0 px-2 py-0.5 border border-[#808080] bg-white font-bold text-blue-900 shadow-inner"
                autoFocus
              />
              <datalist id="insert-pub-list">
                {publications.filter(p => !(p.is_closed && p.is_permanent)).map(p => (
                  <option key={p.publica_id} value={publicationLabel(p)} />
                ))}
              </datalist>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="insert-hawker" className="w-24 font-bold text-slate-800">Hawker</label>
              <input
                id="insert-hawker"
                type="text"
                list="insert-hawker-list"
                value={insertForm.hawkerText}
                onChange={(e) => setInsertForm(f => ({ ...f, hawkerText: e.target.value }))}
                placeholder="Type or choose hawker..."
                className="flex-1 min-w-0 px-2 py-0.5 border border-[#808080] bg-white font-bold text-slate-800 shadow-inner"
              />
              <datalist id="insert-hawker-list">
                {insertHawkerNames.map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
              <div className="flex items-center gap-2">
                <label htmlFor="insert-qty" className="w-24 font-bold text-slate-800">Qty</label>
                <input
                  id="insert-qty"
                  type="number"
                  min={1}
                  value={insertForm.qty}
                  onChange={(e) => setInsertForm(f => ({ ...f, qty: Number(e.target.value) }))}
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold"
                />
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-circulation" className="w-24 font-bold text-slate-800">Circulation</label>
                <select
                  id="insert-circulation"
                  value={insertForm.circulation}
                  onChange={(e) => setInsertForm(f => ({ ...f, circulation: e.target.value }))}
                  className="flex-1 min-w-0 px-2 py-0.5 border border-[#808080] bg-white font-bold text-slate-800"
                >
                  {CIRCULATION_OPTIONS.map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-days" className="w-24 font-bold text-slate-800">Def.Days</label>
                <input
                  id="insert-days"
                  type="text"
                  list="insert-days-list"
                  value={insertForm.fromDay}
                  onChange={(e) => setInsertForm(f => ({ ...f, fromDay: e.target.value }))}
                  title="1=Sunday ... 7=Saturday. 1-7 = every day, 2-6 = Monday to Friday, 1 = Sunday only, 1,4,7 = chosen days"
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold"
                />
                <datalist id="insert-days-list">
                  <option value="1-7">Every day</option>
                  <option value="2-6">Monday to Friday</option>
                  <option value="1">Sunday only</option>
                </datalist>
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-dis" className="w-24 font-bold text-slate-800">Dis. (%)</label>
                <input
                  id="insert-dis"
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  value={insertForm.dis}
                  onChange={(e) => setInsertForm(f => ({ ...f, dis: Number(e.target.value) }))}
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold"
                />
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-sdate" className="w-24 font-bold text-slate-800">St.Dt.</label>
                <DateInput
                  id="insert-sdate"
                  value={insertForm.sDate}
                  onValue={v => setInsertForm(f => ({ ...f, sDate: v }))}
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono"
                />
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-dely" className="w-24 font-bold text-slate-800">Del. (₹)</label>
                <input
                  id="insert-dely"
                  type="number"
                  min={0}
                  step="any"
                  value={insertForm.dely}
                  onChange={(e) => setInsertForm(f => ({ ...f, dely: Number(e.target.value) }))}
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono text-center font-bold"
                />
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="insert-cdate" className="w-24 font-bold text-slate-800">Cl.Dt. (optional)</label>
                <DateInput
                  id="insert-cdate"
                  value={insertForm.cDate}
                  onValue={v => setInsertForm(f => ({ ...f, cDate: v }))}
                  className="flex-1 min-w-0 px-1.5 py-0.5 border border-[#808080] bg-white font-mono"
                />
              </div>
            </div>

            {insertError && (
              <div role="alert" className="p-1.5 bg-red-100 text-red-800 border border-red-400 font-bold text-center">
                {insertError}
              </div>
            )}

            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="submit"
                disabled={isSavingSub}
                className="px-4 py-1 bg-[#D4F0FF] hover:bg-[#BCE5FF] border border-[#006699] text-black font-bold cursor-pointer disabled:opacity-60 disabled:cursor-default"
              >
                {isSavingSub ? 'Saving...' : '💾 Save Item'}
              </button>
              <button
                type="button"
                onClick={() => setIsInsertOpen(false)}
                className="px-4 py-1 bg-[#ECE9D8] border border-black font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stop a paper: the date it stopped */}
      {stopRow && (
        <div className="absolute inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#ECE9D8] border-2 border-white shadow-2xl p-3 w-full max-w-sm space-y-2 text-xs">
            <div className="d2-title bg-[#0A246A] text-white px-2 py-1 font-bold flex justify-between items-center">
              <span>अखबार बंद करें — {subscriptions.find(x => x.sno === stopRow.sno)?.publication_name || ''}</span>
              <button onClick={() => setStopRow(null)} className="text-white hover:text-red-300 font-bold">✕</button>
            </div>
            <div className="flex items-center gap-4 font-bold">
              <label className="flex items-center gap-1 cursor-pointer"><input type="radio" checked={stopRow.kind === 'temp'} onChange={() => setStopRow({ ...stopRow, kind: 'temp', error: '' })} /> अस्थाई (कुछ दिन, Temporary)</label>
              <label className="flex items-center gap-1 cursor-pointer"><input type="radio" checked={stopRow.kind === 'perm'} onChange={() => setStopRow({ ...stopRow, kind: 'perm', error: '' })} /> स्थाई बंद (Permanent)</label>
            </div>
            <label className="flex items-center gap-2 font-bold text-[#000080]">
              {stopRow.kind === 'temp' ? 'से (From)' : 'किस तारीख से बंद'}
              <DateInput autoFocus value={stopRow.date} max={stopRow.kind === 'perm' ? todayLocalIso() : undefined}
                onValue={v => setStopRow({ ...stopRow, date: v, error: '' })}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmStopDate(); } }}
                className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold" />
            </label>
            {stopRow.kind === 'temp' && (
              <label className="flex items-center gap-2 font-bold text-[#000080]">
                तक (To)
                <DateInput value={stopRow.to} min={stopRow.date}
                  onValue={v => setStopRow({ ...stopRow, to: v, error: '' })}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmStopDate(); } }}
                  className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold" />
              </label>
            )}
            <p className="text-[11px] text-slate-600">{stopRow.kind === 'temp'
              ? 'इन दिनों का अखबार नहीं जाएगा और बिल में नहीं जुड़ेगा; "तक" के अगले दिन से अपने आप चालू।'
              : 'जिस दिन अखबार बंद हुआ वह तारीख डालें (एंट्री बाद में कर रहे हों तब भी)।'} Enter = सेव, Esc = वापस।</p>
            {stopRow.error && <div className="text-red-700 font-bold">{stopRow.error}</div>}
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={confirmStopDate} className="px-4 py-1 bg-amber-100 border border-amber-500 font-bold text-amber-900">{stopRow.kind === 'temp' ? 'अस्थाई बंद करें' : 'बंद करें'}</button>
              <button onClick={() => setStopRow(null)} className="px-4 py-1 bg-[#ECE9D8] border border-black font-bold">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Find Customer Popup Dialog */}
      {isFindOpen && (
        <div className="absolute inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#ECE9D8] border-2 border-white shadow-2xl p-3 w-full max-w-xl space-y-2 text-xs flex flex-col max-h-[85vh]">
            <div className="d2-title bg-[#0A246A] text-white px-2 py-1 font-bold flex justify-between items-center">
              <span>Find Customer (ग्राहक खोजें - 24,581 Records)</span>
              <button onClick={() => setIsFindOpen(false)} className="text-white hover:text-red-300 font-bold">✕</button>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Type Name, Hindi Name, Customer ID, or Phone..."
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setEnterPending(false); }}
                onKeyDown={handleFindKey}
                className="flex-1 px-2.5 py-1 border border-slate-400 bg-white font-bold text-blue-900"
                autoFocus
              />
            </div>

            <div className="flex-1 overflow-auto border border-slate-300 bg-white max-h-72">
              {isSearching ? (
                <div className="p-4 text-center text-slate-500 font-bold">Searching 24,581 customers...</div>
              ) : searchResults.length > 0 ? (
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#ECE9D8] sticky top-0 border-b font-bold">
                    <tr>
                      <th className="p-1.5 border-r">ID</th>
                      <th className="p-1.5 border-r">Customer Name</th>
                      <th className="p-1.5 border-r">Hindi Name</th>
                      <th className="p-1.5 border-r">Region</th>
                      <th className="p-1.5">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {searchResults.map((c, ci) => {
                      const regName = regions.find(r => r.region_id === c.region_id)?.region_name || (c as any).region_name || '-';
                      return (
                        <tr
                          key={c.customer_id}
                          onClick={() => handleSelectFoundCustomer(c)}
                          onMouseEnter={() => setFindIndex(ci)}
                          ref={ci === findIndex ? (el => el?.scrollIntoView({ block: 'nearest' })) : undefined}
                          className={`border-b cursor-pointer ${ci === findIndex ? 'bg-[#0A246A] text-white [&_td]:text-white' : 'hover:bg-blue-100'}`}
                        >
                          <td className="p-1.5 border-r font-mono font-bold text-blue-900">#{c.customer_id}</td>
                          <td className="p-1.5 border-r font-bold text-slate-800">{c.name_eng}</td>
                          <td className="p-1.5 border-r text-indigo-900 font-bold">{cleanOrTransliterateHindi(c.name_hindi || '', c.name_eng)}</td>
                          <td className="p-1.5 border-r text-slate-700 font-medium">{regName}</td>
                          <td className="p-1.5">
                            <span className="px-2 py-0.5 bg-blue-700 text-white font-bold text-[10px] rounded-xs">
                              Select
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="p-4 text-center text-slate-500">Type in the search box to find any of the 24,581 customers.</div>
              )}
            </div>

            <div className="flex justify-end pt-1">
              <button onClick={() => setIsFindOpen(false)} className="px-4 py-1 bg-[#ECE9D8] border border-black font-bold">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
