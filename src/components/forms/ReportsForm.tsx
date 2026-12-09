'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useWindowActive } from '@/components/MdiWindow';
import { 
  Printer, RefreshCw, Search, Download, ZoomIn, ZoomOut, 
  ChevronLeft, ChevronRight, FileText, X, Filter, Calendar,
  ArrowLeft, Eye, SlidersHorizontal, CheckSquare
} from 'lucide-react';
import { cleanOrTransliterateHindi } from '@/lib/transliteration';
import { Bill4in1Preview } from '@/components/reports/Bill4in1Preview';
import { BillThermalPreview } from '@/components/reports/BillThermalPreview';
import { useFitWindow } from '@/components/MdiWindow';
import { printBills4in1 } from '@/lib/bill4in1Export';
import { printBillsPreprinted } from '@/lib/billPreprintedExport';
import { printBillsThermal58mm } from '@/lib/billThermalExport';
import ReceiptForm from '@/components/forms/ReceiptForm';
import { printDueList } from '@/lib/dueListPrint';
import { fetchNoSend, setNoSend } from '@/lib/noSend';
import { isDue, dueTotal, byPriority, byRegionThenPriority } from '@/lib/dueRule';
import { printSheet } from '@/lib/printSheet';
import { company, loadCompany } from '@/lib/companyInfo';
import TableReportView, { tableReportCsv, tableRowCount } from '@/components/reports/TableReportView';
import { printReminderSlips, reminderSlipsPageHtml, ReminderSlip } from '@/lib/billThermalExport';
import { REMINDER_GAP_DAYS, reminderAmount, reminderText } from '@/lib/paymentReminder';
import DateInput from '@/components/DateInput';

// A due-list customer with a mobile number a reminder can go to
// A reminder sent this calendar month counts as already sent; the screen asks before sending again
const remindedThisMonth = (when?: string) => {
  if (!when) return false;
  const d = new Date(when), now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};
// A reminder in the last REMINDER_GAP_DAYS days blocks another one; the server checks it per number
const remindedRecently = (when?: string) => !!when && Date.now() - new Date(when).getTime() < REMINDER_GAP_DAYS * 86400000;
const HINDI_MONTH: Record<string, string> = {
  apr: 'अप्रैल', may: 'मई', jun: 'जून', jul: 'जुलाई', aug: 'अगस्त', sep: 'सितंबर',
  oct: 'अक्टूबर', nov: 'नवंबर', dec: 'दिसंबर', jan: 'जनवरी', feb: 'फरवरी', mar: 'मार्च'
};
// A date as the receipt was saved (2026-11-10 or 10/11/2026) or a time, shown as 10/11/2026
const shortDate = (value: any) => {
  const s = String(value || '').trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return s || '-';
};
const remindDay = (when: string) => {
  const d = new Date(when);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const hasMobile = (c: any) => /(?<!\d)[6-9]\d{9}(?!\d)/.test(String(c.phone || '').replace(/\b91(?=[6-9]\d{9}\b)/g, ''));
// 5 a time: the server sends them one after another and must answer within a minute
const REMINDERS_AT_ONCE = 5;

interface ReportsFormProps {
  onClose: () => void;
  initialReport?: string;
  initialRegion?: number | string;
  initialHawker?: number | string;
  initialPub?: number | string;
  regions?: any[];
  hawkers?: any[];
  publications?: any[];
  periodMonth: string;
  periodStartYear: number;
  // Opened from Bill Generation's Print: the same report, region or customer, month and year (n changes each time)
  preset?: { n: number; report: string; region?: string; customerId?: number; customerName?: string; month: string; startYear: number } | null;
}

type WaRegionStatus = Record<string, { total: number; sent: number; manual: number }>;

// Regions starting with Z are hidden from Region Wise Bill Printing (same rule in /api/reports)
const isHiddenBillRegion = (name: unknown) => /^\s*z/i.test(String(name || ''));

// Last WhatsApp region counts per month, so the dropdown is red straight away while it refreshes
const waRegionCache = new Map<string, WaRegionStatus>();

// List reports drawn by TableReportView from /api/reports/table, with the filters each one asks for
type TableFilter = 'dates' | 'day' | 'kind' | 'month' | 'circ' | 'view' | 'region' | 'hawker' | 'pub' | 'publisher' | 'collector' | 'book' | 'customer';
const TABLE_FILTERS: Record<string, TableFilter[]> = {
  hawker_daily_qty: ['day', 'kind', 'hawker', 'region'],
  region_pub_daily: ['day', 'kind', 'circ', 'region'],
  hawker_magazine_qty: ['day', 'hawker', 'region'],
  collection_datewise: ['dates', 'region', 'collector'],
  collection_hawker_datewise: ['dates', 'collector', 'region'],
  receipt_nowise: ['dates', 'collector', 'book', 'region'],
  receipt_realamt: ['dates', 'collector', 'book', 'region'],
  dues_ledger: ['region'],
  previous_dues_wise: ['region'],
  collection_agent_dues: ['dates', 'collector'],
  discontinue_datewise: ['dates', 'region'],
  discontinue_hawkerwise: ['dates', 'hawker', 'region'],
  purchase_datewise: ['dates', 'publisher'],
  purchase_publisherwise: ['dates', 'publisher', 'pub'],
  countersale_datewise: ['dates', 'pub'],
  countersale_pubwise: ['dates', 'pub'],
  retailsale_region_datewise: ['dates', 'customer', 'region', 'pub'],
  consolidated_sale: ['month', 'region', 'pub'],
  daily_sale: ['month', 'region', 'pub'],
  region_start_end: ['dates', 'region', 'pub'],
  cust_pub_starting: ['dates', 'pub', 'hawker', 'region'],
  cust_choose_pub: ['view', 'hawker', 'region', 'pub'],
  circ_type_pub: ['region', 'pub'],
  hawker_cust_priority: ['hawker', 'circ', 'region'],
  hawker_report_datewise: ['dates', 'collector'],
  sticker_printing: ['region', 'hawker', 'pub']
};

const REPORT_INFO: Record<string, { title: string; category: string; hasRegion?: boolean; hasHawker?: boolean; hasPub?: boolean; hasPeriod?: boolean; hasCustId?: boolean }> = {
  bill_print_region: { title: 'Region Wise Bill Printing', category: 'Bill Printing', hasRegion: true, hasPeriod: true },
  bill_print_single: { title: 'Single Bill Printing', category: 'Bill Printing', hasCustId: true, hasPeriod: true },
  bill_paid_report: { title: 'Bill Paid Report', category: 'Bill Printing', hasRegion: true, hasPeriod: true },
  hawker_daily_qty: { title: 'Quantity of Newspaper and Magazine', category: 'Hawker Wise Report', hasHawker: true, hasRegion: true },
  hawker_magazine_qty: { title: 'Quantity of Magazine', category: 'Hawker Wise Report', hasHawker: true, hasRegion: true },
  dues_ledger: { title: 'Customer Outstanding Dues Ledger', category: 'Outstanding Report', hasRegion: true },
  previous_dues_wise: { title: 'Previous Dues Wise Report', category: 'Outstanding Report', hasRegion: true },
  due_region_summary: { title: 'Due Region Wise Summary', category: 'Outstanding Report', hasRegion: true, hasPeriod: false },
  collection_agent_dues: { title: 'Collection Agent Report', category: 'Outstanding Report', hasPeriod: true },
  cust_detail_month: { title: 'Customer Detail / Month Register', category: 'Customer', hasRegion: true, hasPeriod: true },
  cust_detail: { title: 'Customer Detail', category: 'Customer', hasCustId: true, hasRegion: true, hasPeriod: false },
  cust_monthwise: { title: 'Customer MonthWise Detail', category: 'Customer', hasCustId: true, hasRegion: true },
  cust_pub_starting: { title: 'Customer Publication Starting', category: 'Publication Daily Report', hasPub: true, hasHawker: true },
  circ_type_pub: { title: 'Circulation Type Publication Report', category: 'Publication Daily Report' },
  cust_choose_pub: { title: 'Hawker/Region Newspapers Report', category: 'Publication Daily Report', hasPub: true },
  discontinue_datewise: { title: 'Discontinue Date Wise', category: 'Discontinue', hasPeriod: true },
  discontinue_hawkerwise: { title: 'Discontinue Hawker Wise With Address', category: 'Discontinue', hasHawker: true },
  purchase_datewise: { title: 'Purchase Date Wise Report', category: 'Purchase', hasPeriod: true },
  purchase_publisherwise: { title: 'Purchase Publisher Wise', category: 'Purchase' },
  countersale_datewise: { title: 'Counter Sale Date Wise', category: 'Counter Sale', hasPeriod: true },
  countersale_pubwise: { title: 'Counter Sale Publication Wise', category: 'Counter Sale', hasPub: true },
  retailsale_region_datewise: { title: 'Retail Sale Region Date Wise Report', category: 'Retail Customer Sale To Permanent', hasRegion: true, hasPeriod: true },
  receipt_nowise: { title: 'Receipt Number Wise Report', category: 'Reciept', hasPeriod: true },
  receipt_realamt: { title: 'Receipt Number Wise Report', category: 'Reciept', hasPeriod: true },
  hawker_cust_priority: { title: "Hawker's Customer Priority", category: "Hawker's Customer Priority", hasHawker: true },
  sticker_printing: { title: 'Sticker Printing', category: 'Sticker Printing', hasRegion: true },
  consolidated_sale: { title: 'Consolidated Sale Report', category: 'Sale', hasPeriod: true },
  daily_sale: { title: 'Sale Report', category: 'Sale', hasPeriod: true },
  region_pub_daily: { title: 'Region Wise Publication Report', category: 'Publication Daily Report', hasRegion: true, hasPeriod: true },
  region_start_end: { title: 'Region-Wise Start End Report', category: 'Publication Daily Report', hasRegion: true, hasPeriod: true },
  hawker_report_datewise: { title: 'Hawker Report Datewise', category: 'Hawker Report Datewise', hasPeriod: true },
  collection_hawker_datewise: { title: 'Collection Hawker Datewise', category: 'Collection Hawker Datewise', hasHawker: true, hasPeriod: true },
  collection_datewise: { title: 'Collection Datewise', category: 'Collection Datewise', hasPeriod: true },
};

export default function ReportsForm({ 
  onClose, 
  initialReport = 'hawker_daily_qty',
  initialRegion = 'all',
  initialHawker = 'all',
  initialPub = 'all',
  regions: propsRegions = [],
  hawkers: propsHawkers = [],
  publications: propsPubs = [],
  periodMonth,
  periodStartYear,
  preset = null
}: ReportsFormProps) {
  const windowActive = useWindowActive();
  const [viewMode, setViewMode] = useState<'criteria' | 'preview'>('criteria');
  // Esc on a report goes back to its range screen; Esc there closes Reports
  useEffect(() => {
    if (viewMode !== 'preview') return;
    const back = (e: KeyboardEvent) => {
      if (!windowActive.current) return; // only the window in front
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setViewMode('criteria');
    };
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [viewMode]);
  // Where the bill previews put their Prev / Next, WhatsApp and Print buttons
  const [billBarSlot, setBillBarSlot] = useState<HTMLDivElement | null>(null);
  const [activeReport, setActiveReport] = useState<string>(initialReport);
  // The white report page, so Print sends only the page to the printer
  const sheetRef = useRef<HTMLDivElement>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Filters / Parameters
  const [regions, setRegions] = useState<any[]>(propsRegions || []);
  const [hawkers, setHawkers] = useState<any[]>(propsHawkers || []);
  // The same hawker name is saved under several hawker numbers: one choice per name, covering all its numbers
  const hawkerGroups = useMemo(() => {
    const byName = new Map<string, { name: string; ids: string[]; priority: number }>();
    for (const h of hawkers) {
      const name = String(h.name || h.hawker_name || '').trim();
      const id = String(h.hawker_id || h.id || '');
      if (!name || !/^\d+$/.test(id)) continue;
      const key = name.toLowerCase();
      // Priority 1, 2, 3 ... first, 0 (e.g. Whatsapp) at the end, none after that
      if (!byName.has(key)) byName.set(key, { name, ids: [], priority: h.priority === null || h.priority === undefined ? 1e9 : h.priority === 0 ? 1e8 : h.priority });
      byName.get(key)!.ids.push(id);
    }
    return Array.from(byName.values())
      .map(g => ({ ...g, value: g.ids.join(',') }))
      // In priority order (Hawker Master), then by name
      .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  }, [hawkers]);
  const [publications, setPublications] = useState<any[]>(propsPubs || []);
  const [selectedRegion, setSelectedRegion] = useState<string>(initialRegion !== undefined && initialRegion !== 'undefined' ? String(initialRegion) : 'all');
  const [selectedHawker, setSelectedHawker] = useState<string>(initialHawker !== undefined && initialHawker !== 'undefined' ? String(initialHawker) : 'all');
  const [selectedPub, setSelectedPub] = useState<string>(initialPub !== undefined && initialPub !== 'undefined' ? String(initialPub) : 'all');
  const [selectedMonth, setSelectedMonth] = useState<string>(periodMonth);
  const [selectedYear, setSelectedYear] = useState<string>(String(periodStartYear));
  const [targetCustId, setTargetCustId] = useState<string>('');
  const [selectedCustName, setSelectedCustName] = useState<string>('');
  const [customerSuggestions, setCustomerSuggestions] = useState<any[]>([]);
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState<boolean>(false);
  const [isSearchingCustomers, setIsSearchingCustomers] = useState<boolean>(false);
  const [highlightedCustIndex, setHighlightedCustIndex] = useState<number>(0);
  const [billBatchLimit, setBillBatchLimit] = useState<number>(0);
  const [billPrintMode, setBillPrintMode] = useState<'detail' | 'simple'>('simple');
  const [billPrinterType, setBillPrinterType] = useState<'4in1_a4' | 'preprinted_a4' | 'thermal_58mm'>('preprinted_a4');
  // WhatsApp sent counts per region for the selected month
  const [waRegionStatus, setWaRegionStatus] = useState<WaRegionStatus>({});
  const [waRegionError, setWaRegionError] = useState('');
  const [isUpdatingWaRegion, setIsUpdatingWaRegion] = useState(false);

  // List reports: date range (this month so far), collector and publisher
  const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  // The chosen period's month: from its 1st to its last day (to today, for the month running now)
  const periodRange = (month: string, startYear: number) => {
    const idx = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].indexOf(month);
    if (idx < 0) return { from: isoOf(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: isoOf(new Date()) };
    const year = idx < 3 ? Number(startYear) + 1 : Number(startYear);
    const last = new Date(year, idx + 1, 0);
    const end = last > new Date() && new Date() >= new Date(year, idx, 1) ? new Date() : last;
    return { from: isoOf(new Date(year, idx, 1)), to: isoOf(end) };
  };
  const [fromDate, setFromDate] = useState<string>(() => periodRange(periodMonth, periodStartYear).from);
  const [toDate, setToDate] = useState<string>(() => periodRange(periodMonth, periodStartYear).to);
  // A new period chosen while the report is open moves its month and dates too
  useEffect(() => {
    setSelectedMonth(periodMonth);
    setSelectedYear(String(periodStartYear));
    const r = periodRange(periodMonth, periodStartYear);
    setFromDate(r.from); setToDate(r.to);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodMonth, periodStartYear]);
  const [collectors, setCollectors] = useState<{ collect_id: number; name: string }[]>([]);
  const [publishersList, setPublishersList] = useState<{ publish_id: number; name: string }[]>([]);
  const [selectedCollector, setSelectedCollector] = useState<string>('all');
  const [selectedPublisher, setSelectedPublisher] = useState<string>('all');
  // Receipt books (Receipt Allotment): 'all' or '101-200'
  const [books, setBooks] = useState<{ collect_id: number; collector_name: string; from: number; to: number }[]>([]);
  const [selectedBook, setSelectedBook] = useState<string>('all');
  // Receipt Number Wise: a typed receipt number range (used in place of a book; empty = the book chosen above)
  const [recFrom, setRecFrom] = useState('');
  const [recTo, setRecTo] = useState('');
  const pickReceiptRange = (fromText: string, toText: string) => {
    const a = fromText.replace(/\D/g, ''), b = toText.replace(/\D/g, '');
    setRecFrom(a); setRecTo(b);
    if (a && b && Number(b) >= Number(a)) setSelectedBook(`${Number(a)}-${Number(b)}`);
    else if (a && !b) setSelectedBook(`${Number(a)}-${Number(a)}`);
    else if (!a && !b) setSelectedBook('all');
  };
  // One-day reports (Daily Quantity): today unless changed
  // Daily Quantity: newspapers, magazines or both
  const [paperKind, setPaperKind] = useState<'newspaper' | 'magazine' | 'all'>('newspaper');
  // ... as a table, or one box per hawker like the office's paper sheet (fits A4)
  const [boxPrint, setBoxPrint] = useState(false);
  // Hawker/Region Newspapers: full detail, or only papers and names (two lists side by side)
  const [simpleView, setSimpleView] = useState(false);
  // Morning / Evening papers ('' = both), as in the old software's reports
  const [circ, setCirc] = useState<'' | 'Morning' | 'Evening'>('');
  const [dayDate, setDayDate] = useState<string>(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const tableFilters = TABLE_FILTERS[activeReport];
  const isTable = !!tableFilters;
  // Bills show only the bills: no report heading and no page bar above them
  const isBillView = activeReport === 'bill_print_region' || activeReport === 'bill_print_single';
  useEffect(() => {
    fetch('/api/collection-agents?active=1').then(r => r.json()).then(d => setCollectors((d.agents || []).filter((a: any) => a.name))).catch(() => {});
    fetch('/api/receipt-allotment').then(r => r.json()).then(d => setBooks((d.all_allotments || [])
      .map((b: any) => ({ collect_id: Number(b.collect_id) || 0, collector_name: String(b.collector_name || ''), from: Number(b.receipt_from) || 0, to: Number(b.receipt_to) || 0 }))
      // A book entered twice for the same collector shows once
      .filter((b: any, i: number, all: any[]) => b.from && b.to && all.findIndex((x: any) => x.collect_id === b.collect_id && x.from === b.from && x.to === b.to) === i)
      .sort((a: any, b: any) => a.from - b.from))).catch(() => {});
    fetch('/api/publishers').then(r => r.json()).then(d => {
      const list = d.publishers || d.data || (Array.isArray(d) ? d : []);
      setPublishersList(list.map((x: any) => ({ publish_id: Number(x.publish_id ?? x.Publish_id), name: String(x.name ?? x.Name ?? '') })).filter((x: any) => x.name));
    }).catch(() => {});
  }, []);

  // The firm's details for the page heading (Master > Company)
  const [firm, setFirm] = useState(company());
  useEffect(() => { loadCompany().then(() => setFirm(company())); }, []);

  // Report Data
  const [reportData, setReportData] = useState<any>(null);
  // A saved bill PDF is named by its region (or customer) and month, e.g. Bills_SCL_November_2026
  const billFileTitle = (() => {
    const rows: any[] = reportData?.rows || [];
    const regions = Array.from(new Set(rows.map(r => String(r.region_name || '').trim()).filter(Boolean)));
    const who = activeReport === 'bill_print_single' && rows[0]
      ? `${rows[0].customer_id}_${rows[0].customer_name || ''}`
      : regions.length === 1 ? regions[0] : 'All_Regions';
    return `Bills_${who}_${selectedMonth}_${selectedYear}`.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_');
  })();
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Due list: WhatsApp payment reminders and the Paid button (one customer's receipt entry)
  const [remindPicked, setRemindPicked] = useState<Set<number>>(new Set());
  // Customers left out of WhatsApp "send to all" (organisations billed every few months); saved for every computer
  const [noSend, setNoSendIds] = useState<Set<number>>(new Set());
  const toggleNoSend = async (id: number) => {
    try { setNoSendIds(await setNoSend(id, !noSend.has(id))); }
    catch (err: any) { alert(`सेव नहीं हुआ: ${err.message || err}`); }
  };
  const [remindAsk, setRemindAsk] = useState<any[] | null>(null);
  const [remindBusy, setRemindBusy] = useState(false);
  const [remindStatus, setRemindStatus] = useState('');
  const [paidFor, setPaidFor] = useState<any | null>(null);
  // The due list shows each customer's reminder slip (58mm, as on WhatsApp) or the printed list
  const [dueView, setDueView] = useState<'58mm' | 'list'>('58mm');
  const [slipData, setSlipData] = useState<{ date: string; slips: Record<string, any> } | null>(null);
  const [slipLoading, setSlipLoading] = useState(false);
  const [slipHeight, setSlipHeight] = useState(600);
  // When each customer on the due list was last sent a reminder: { customer_id: time }
  const [remindLast, setRemindLast] = useState<Record<string, string>>({});

  const loadRemindLast = useCallback(async (ids: number[]) => {
    const last: Record<string, string> = {};
    try {
      for (let i = 0; i < ids.length; i += 300) {
        const res = await fetch(`/api/whatsapp/reminder?sent_for=${ids.slice(i, i + 300).join(',')}`, { cache: 'no-store' });
        const json = await res.json();
        if (res.ok) Object.assign(last, json.last || {});
      }
    } finally {
      setRemindLast(last);
    }
  }, []);

  // Due list region menu: how many customers of each region were reminded this month
  const [remindRegions, setRemindRegions] = useState<Record<string, number>>({});
  const loadRemindRegions = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/reminder?region_status=1', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) setRemindRegions(json.regions || {});
    } catch {
      setRemindRegions({});
    }
  }, []);
  // The newest billed month (which can be left out), the last receipt and the last restore
  const [remindOpts, setRemindOpts] = useState<{ latest_month?: string | null; last_receipt?: any; restored?: any } | null>(null);
  // Off unless chosen: the due shown is the full balance up to the last processed bill
  const [leaveLatest, setLeaveLatest] = useState(false);
  const [minDue, setMinDue] = useState(50);
  const loadRemindOpts = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/reminder?options=1', { cache: 'no-store' });
      const json = await res.json();
      setRemindOpts(res.ok ? json : null);
    } catch {
      setRemindOpts(null);
    }
  }, []);
  useEffect(() => {
    if (activeReport === 'due_region_summary') { loadRemindRegions(); loadRemindOpts(); fetchNoSend().then(setNoSendIds).catch(() => {}); }
  }, [activeReport, loadRemindRegions, loadRemindOpts]);
  const leaveOut = leaveLatest && remindOpts?.latest_month ? remindOpts.latest_month : '';

  useEffect(() => {
    if (activeReport === 'due_region_summary' && reportData?.view === 'customers') {
      loadRemindLast(reportData.rows.filter((c: any) => isDue(c.final_balance)).map((c: any) => Number(c.customer_id)));
    } else {
      setRemindLast({});
    }
  }, [activeReport, reportData, loadRemindLast]);

  const loadWaRegionStatus = useCallback(async () => {
    const cacheKey = `${selectedMonth}|${selectedYear}`;
    setWaRegionStatus(waRegionCache.get(cacheKey) || {});
    try {
      const params = new URLSearchParams({ month: selectedMonth, year: selectedYear });
      const res = await fetch(`/api/whatsapp/regions?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load WhatsApp region status');
      waRegionCache.set(cacheKey, data.regions || {});
      setWaRegionStatus(data.regions || {});
      setWaRegionError('');
    } catch (err: any) {
      console.warn('WhatsApp region status error:', err);
      setWaRegionStatus({});
      setWaRegionError('Could not check which regions were already sent on WhatsApp.');
    }
  }, [selectedMonth, selectedYear]);

  // Follow the app's Period, including when it is changed while this form is open
  useEffect(() => {
    setSelectedMonth(periodMonth);
    setSelectedYear(String(periodStartYear));
  }, [periodMonth, periodStartYear]);

  // The report or bill preview gets a big window (wide, down to the desk's bottom); the Parameters
  // screen goes back to its own small size
  const fitWindow = useFitWindow();
  useEffect(() => {
    if (viewMode === 'preview') fitWindow({ width: 1040, height: 'full' });
    else fitWindow({ width: 560, height: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  // Bill Generation's Print: open Bill Printing on exactly what was billed
  useEffect(() => {
    if (!preset) return;
    setActiveReport(preset.report);
    setSelectedMonth(preset.month);
    setSelectedYear(String(preset.startYear));
    if (preset.report === 'bill_print_single' && preset.customerId) {
      setTargetCustId(String(preset.customerId));
      setSelectedCustName(preset.customerName || '');
    } else {
      setSelectedRegion(preset.region || 'all');
      setTargetCustId('');
      setSelectedCustName('');
    }
    setCurrentPage(1);
    setViewMode('criteria');
    setErrorMessage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.n]);

  // Sync initialReport when prop changes
  useEffect(() => {
    if (initialReport) {
      setActiveReport(initialReport);
      setCurrentPage(1);
      setViewMode('criteria');
      setErrorMessage(null);
    }
  }, [initialReport]);

  // Load Dropdown Metadata with API & Local Fallback
  useEffect(() => {
    if (propsRegions && propsRegions.length > 0) {
      setRegions(propsRegions);
    } else {
      fetch('/api/regions')
        .then(r => r.json())
        .then(d => {
          if (d.regions && d.regions.length > 0) setRegions(d.regions);
          else if (Array.isArray(d)) setRegions(d);
        })
        .catch(() => {});
    }

    if (propsHawkers && propsHawkers.length > 0) {
      setHawkers(propsHawkers);
    } else {
      fetch('/api/hawkers')
        .then(r => r.json())
        .then(d => {
          if (d.hawkers && d.hawkers.length > 0) setHawkers(d.hawkers);
          else if (Array.isArray(d)) setHawkers(d);
        })
        .catch(() => {});
    }

    if (propsPubs && propsPubs.length > 0) {
      setPublications(propsPubs);
    } else {
      fetch('/api/publications?with_rates=true&open=1')
        .then(r => r.json())
        .then(d => {
          if (d.publications && d.publications.length > 0) setPublications(d.publications);
          else if (Array.isArray(d)) setPublications(d);
        })
        .catch(() => {});
    }
  }, [propsRegions, propsHawkers, propsPubs]);

  // Live search customers for autocomplete in Single Bill Printing
  const handleCustomerSearch = useCallback(async (query: string) => {
    setTargetCustId(query);
    setSelectedCustName('');
    const q = query.trim();
    if (!q) {
      setCustomerSuggestions([]);
      setIsCustomerDropdownOpen(false);
      return;
    }

    setIsSearchingCustomers(true);
    try {
      const res = await fetch(`/api/customers?search=${encodeURIComponent(q)}&limit=15&open=1`);
      const data = await res.json();
      const found = data?.customers || (Array.isArray(data) ? data : []);
      // A customer number typed in full puts that customer first, so Enter picks the right one
      const list = [...found].sort((a: any, b: any) => Number(String(b.customer_id) === q) - Number(String(a.customer_id) === q));
      setCustomerSuggestions(list);
      setHighlightedCustIndex(0);
      setIsCustomerDropdownOpen(list.length > 0);
    } catch (err) {
      console.warn('Customer search error:', err);
    } finally {
      setIsSearchingCustomers(false);
    }
  }, []);

  const handleSelectCustomer = (cust: any) => {
    setTargetCustId(String(cust.customer_id));
    setSelectedCustName(cust.name_eng || cust.name_hindi || `Customer #${cust.customer_id}`);
    setIsCustomerDropdownOpen(false);
  };

  // A report with a customer choice: once a customer is chosen, region cannot be chosen
  const regionLocked = !!tableFilters?.includes('customer') && /^\d+$/.test(targetCustId.trim());

  // Fetch Report Data from API
  const fetchReport = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      if (activeReport === 'cust_detail' || activeReport === 'cust_monthwise') {
        const id = targetCustId.trim();
        const regionPicked = /^\d+$/.test(selectedRegion);
        if (!/^\d+$/.test(id) && !regionPicked) throw new Error('ग्राहक चुनें, या पूरे क्षेत्र के लिए Region चुनें।');
        const q = new URLSearchParams({ kind: activeReport === 'cust_detail' ? 'detail' : 'monthwise', year: selectedYear });
        if (/^\d+$/.test(id)) q.set('customer_id', id); else q.set('region_id', selectedRegion);
        const res = await fetch(`/api/reports/customer?${q.toString()}`, { cache: 'no-store' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Could not load the report');
        setReportData(json);
        setTotalPages(1);
        return;
      }
      if (TABLE_FILTERS[activeReport]) {
        const f = TABLE_FILTERS[activeReport];
        const q = new URLSearchParams({ type: activeReport });
        if (f.includes('dates')) { q.set('from', fromDate); q.set('to', toDate); }
        if (f.includes('day')) { q.set('from', dayDate); q.set('to', dayDate); }
        if (f.includes('kind')) { q.set('kind', paperKind); if (boxPrint && activeReport === 'hawker_daily_qty') q.set('layout', 'boxes'); }
        if (f.includes('month')) q.set('month', selectedMonth);
        if (f.includes('view') && simpleView) q.set('layout', 'simple');
        if (f.includes('circ') && circ) q.set('circ', circ);
        // One customer chosen -> that customer only, region is not used
        const oneCustomer = f.includes('customer') && /^\d+$/.test(targetCustId.trim());
        if (oneCustomer) q.set('customer', targetCustId.trim());
        if (!oneCustomer && f.includes('region') && /^\d+$/.test(selectedRegion)) q.set('region', selectedRegion);
        if (f.includes('hawker') && /^\d+(,\d+)*$/.test(selectedHawker)) q.set('hawker', selectedHawker);
        if (f.includes('pub') && /^\d+$/.test(selectedPub)) q.set('pub', selectedPub);
        if (f.includes('publisher') && /^\d+$/.test(selectedPublisher)) q.set('publisher', selectedPublisher);
        if (f.includes('collector') && /^\d+$/.test(selectedCollector)) q.set('collector', selectedCollector);
        if (f.includes('book') && /^\d+-\d+$/.test(selectedBook)) q.set('book', selectedBook);
        const res = await fetch(`/api/reports/table?${q.toString()}`, { cache: 'no-store' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Could not load the report');
        setReportData({ ...json, kind: 'table', type: activeReport });
        setTotalPages(1);
        return;
      }
      const params = new URLSearchParams({
        type: activeReport,
        region_id: selectedRegion,
        hawker_id: selectedHawker,
        publica_id: selectedPub,
        month: selectedMonth,
        year: selectedYear,
        page: String(currentPage),
        limit: activeReport.includes('bill_print') ? (billBatchLimit === 0 ? '9999' : String(billBatchLimit)) : '50',
        search: targetCustId || searchQuery
      });

      const res = await fetch(`/api/reports?${params.toString()}`);
      const json = await res.json();
      if (res.ok) {
        setReportData(json);
        setTotalPages(json.total_pages || 1);
        setErrorMessage(null);
      } else {
        setReportData(null);
        setErrorMessage(json.error || 'Failed to load report data.');
      }
    } catch (err: any) {
      console.error('Failed to load report:', err);
      setErrorMessage(err.message || 'An error occurred while loading report.');
    } finally {
      setIsLoading(false);
    }
  }, [activeReport, selectedRegion, selectedHawker, selectedPub, selectedMonth, selectedYear, currentPage, searchQuery, targetCustId, billBatchLimit, fromDate, toDate, selectedCollector, selectedPublisher, selectedBook, dayDate, paperKind, boxPrint, circ, simpleView]);

  useEffect(() => {
    if (viewMode === 'preview') {
      fetchReport();
    }
  }, [viewMode, fetchReport]);

  // A different report never draws the last report's data, which may have another shape
  useEffect(() => {
    setReportData(null);
  }, [activeReport]);

  // "All Regions (Customer List)" belongs to the due summary only
  useEffect(() => {
    if (activeReport !== 'due_region_summary' && selectedRegion === 'all_list') setSelectedRegion('all');
  }, [activeReport, selectedRegion]);

  const now = new Date();
  const printDateStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()} ${now.toLocaleTimeString()}`;

  // Reload on return from the preview too, so bills just sent turn the region red
  useEffect(() => {
    if (activeReport === 'bill_print_region' && viewMode === 'criteria') loadWaRegionStatus();
  }, [activeReport, viewMode, loadWaRegionStatus]);

  // Counts the send right away instead of waiting for the reload
  const handleBillsSent = (sentBills: { region_id?: number | string }[]) => {
    const cacheKey = `${selectedMonth}|${selectedYear}`;
    const next = { ...(waRegionCache.get(cacheKey) || {}) };
    sentBills.forEach(b => {
      const entry = next[String(b.region_id)];
      if (entry) next[String(b.region_id)] = { ...entry, sent: Math.min(entry.total, entry.sent + 1) };
    });
    waRegionCache.set(cacheKey, next);
    setWaRegionStatus(next);
  };

  const selectedRegionWa = selectedRegion !== 'all' ? waRegionStatus[selectedRegion] : undefined;
  const selectedRegionName = regions.find(r => String(r.region_id || r.id) === selectedRegion)?.region_name || `#${selectedRegion}`;

  const updateWaRegionMark = async (request: () => Promise<Response>) => {
    setIsUpdatingWaRegion(true);
    try {
      const res = await request();
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update the region');
      await loadWaRegionStatus();
    } catch (err: any) {
      setWaRegionError(err?.message || 'Could not update the region.');
    } finally {
      setIsUpdatingWaRegion(false);
    }
  };

  const handleMarkRegionSent = () => {
    if (!window.confirm(`Mark all ${selectedMonth} ${selectedYear} bills of ${selectedRegionName} as already sent on WhatsApp?\n\nNothing will be sent to customers. WhatsApp Bill (All) will then treat them as already sent.`)) return;
    updateWaRegionMark(() => fetch('/api/whatsapp/regions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region_id: selectedRegion, month: selectedMonth, year: selectedYear })
    }));
  };

  const handleUnmarkRegionSent = () => {
    if (!window.confirm(`Remove the "sent before" mark from ${selectedRegionName}? Bills really sent on WhatsApp stay recorded.`)) return;
    const params = new URLSearchParams({ region_id: selectedRegion, month: selectedMonth, year: selectedYear });
    updateWaRegionMark(() => fetch(`/api/whatsapp/regions?${params.toString()}`, { method: 'DELETE' }));
  };

  const handleShowPreview = () => {
    setViewMode('preview');
  };

  // Sends the reminder a few customers at a time and says how it went. A group that gets no answer (the
  // server took too long, the internet dropped) no longer stops the run: it is counted, the run carries
  // on, and everyone not reached is tried once more at the end, one by one. Who was still missed, and
  // why, stays on screen (Rahul, 9 Dec 2026: "send to all" sometimes left customers out).
  const sendReminders = async (list: any[]) => {
    setRemindAsk(null);
    setRemindBusy(true);
    const nameOf = new Map(list.map(c => [Number(c.customer_id), String(c.name || c.name_eng || `#${c.customer_id}`)]));
    // customer -> 'sent' | 'skipped: reason' | 'failed: reason'
    const result = new Map<number, { status: 'sent' | 'skipped' | 'failed'; reason?: string }>();
    const hindiWhy = (r: any) => String(r || '')
      .replace(/^Customer not found$/, 'ग्राहक नहीं मिला').replace(/^Nothing due$/, 'बकाया नहीं')
      .replace(/^Due Rs (\d+) or less$/, 'बकाया ₹$1 या कम').replace(/^No mobile number$/, 'मोबाइल नहीं')
      .replace(/^Reminded in the last (\d+) days$/, 'पिछले $1 दिन में भेजा जा चुका');
    const tally = () => {
      let sent = 0, skipped = 0, failed = 0;
      result.forEach(r => { if (r.status === 'sent') sent++; else if (r.status === 'skipped') skipped++; else failed++; });
      return { sent, skipped, failed };
    };
    const sendGroup = async (ids: number[]) => {
      try {
        const res = await fetch('/api/whatsapp/reminder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customer_ids: ids, leave_out: leaveOut, min_amount: minDue })
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || `सर्वर ने जवाब नहीं दिया (${res.status})`);
        for (const id of ids) {
          const mine = (json.results || []).filter((r: any) => Number(r.customer_id) === id);
          if (mine.some((r: any) => r.status === 'sent')) result.set(id, { status: 'sent' });
          else if (mine.length && mine.every((r: any) => r.status === 'skipped')) result.set(id, { status: 'skipped', reason: hindiWhy(mine[0].reason) });
          else result.set(id, { status: 'failed', reason: hindiWhy(mine[0]?.reason) || 'जवाब नहीं आया' });
        }
      } catch (err: any) {
        for (const id of ids) result.set(id, { status: 'failed', reason: err?.message || 'इंटरनेट / सर्वर से जवाब नहीं' });
      }
    };
    try {
      const ids = list.map(c => Number(c.customer_id));
      for (let i = 0; i < ids.length; i += REMINDERS_AT_ONCE) {
        const t = tally();
        setRemindStatus(`भेज रहे हैं... ${i} / ${ids.length}  —  ✓ भेजे: ${t.sent} · छोड़े: ${t.skipped} · ✗ नहीं गए: ${t.failed}`);
        await sendGroup(ids.slice(i, i + REMINDERS_AT_ONCE));
      }
      // Once more, one at a time, for everyone the first round did not reach
      const again = ids.filter(id => result.get(id)?.status === 'failed');
      for (let k = 0; k < again.length; k++) {
        setRemindStatus(`${again.length} नहीं गए — फिर भेज रहे हैं... ${k} / ${again.length}`);
        await sendGroup([again[k]]);
      }
      const t = tally();
      const reasons = new Map<string, number>();
      result.forEach(r => { if (r.status === 'skipped' && r.reason) reasons.set(r.reason, (reasons.get(r.reason) || 0) + 1); });
      const why = Array.from(reasons.entries()).map(([r, n]) => `${r}: ${n}`).join(' · ');
      const missed = ids.filter(id => result.get(id)?.status === 'failed')
        .map(id => `#${id} ${nameOf.get(id)} — ${result.get(id)?.reason}`);
      setRemindStatus(`पूरा हुआ — ${ids.length} में से: ✓ भेजे ${t.sent} · छोड़े ${t.skipped} · ✗ नहीं गए ${t.failed}`
        + (why ? `\nछोड़े क्यों: ${why}` : '')
        + (missed.length ? `\nनहीं गए (दो बार कोशिश की):\n${missed.join('\n')}` : ''));
      setRemindPicked(new Set());
    } finally {
      setRemindBusy(false);
      loadRemindRegions();
      if (reportData?.view === 'customers') {
        loadRemindLast(reportData.rows.filter((c: any) => isDue(c.final_balance)).map((c: any) => Number(c.customer_id)));
      }
    }
  };

  // The due list prints as its own clean list; asked first: Detail (the old list with the address) or Short
  // ("Amt | name - mobile", two columns)
  const [askDueLayout, setAskDueLayout] = useState(false);
  const printDueListNow = () => {
    if (dueView === '58mm') { printReminderSlips(slipsToSend); return; }
    setAskDueLayout(true);
  };
  const printDueListAs = (layout: 'detail' | 'short') => {
    setAskDueLayout(false);
    const regionName = selectedRegion === 'all_list' ? 'सभी क्षेत्र'
      : regions.find(r => String(r.region_id || r.id) === String(selectedRegion))?.region_name || `#${selectedRegion}`;
    printDueList(reportData?.rows || [], {
      regionName,
      regionId: selectedRegion === 'all_list' ? '' : selectedRegion,
      showRegion: selectedRegion === 'all_list',
      layout
    });
  };
  useEffect(() => {
    if (!askDueLayout) return;
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'escape') { e.preventDefault(); setAskDueLayout(false); }
      else if (k === 'd') { e.preventDefault(); printDueListAs('detail'); }
      else if (k === 's') { e.preventDefault(); printDueListAs('short'); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  const isDueCustomerList = activeReport === 'due_region_summary' && reportData?.view === 'customers';
  const dueRowsSorted: any[] = isDueCustomerList
    ? reportData.rows.filter((c: any) => isDue(c.final_balance)).sort(selectedRegion === 'all_list' ? byRegionThenPriority : byPriority)
    : [];

  // Each due customer's reminder slip figures, worked out on the server like the WhatsApp image
  useEffect(() => {
    if (!isDueCustomerList || dueView !== '58mm') return;
    const ids = dueRowsSorted.map(c => Number(c.customer_id));
    let stop = false;
    (async () => {
      setSlipLoading(true);
      setSlipData(null);
      const slips: Record<string, any> = {};
      let date = '';
      try {
        for (let i = 0; i < ids.length && !stop; i += 150) {
          const q = new URLSearchParams({ slips: ids.slice(i, i + 150).join(',') });
          if (leaveOut) q.set('leave_out', leaveOut);
          const res = await fetch(`/api/whatsapp/reminder?${q.toString()}`, { cache: 'no-store' });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || 'Could not load the slips');
          Object.assign(slips, json.slips || {});
          date = json.date || date;
        }
        if (!stop) setSlipData({ date, slips });
      } catch (err: any) {
        if (!stop) setRemindStatus(`स्लिप नहीं बनीं: ${err.message || err}`);
      } finally {
        if (!stop) setSlipLoading(false);
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportData, dueView, leaveOut]);

  const reminderSlips: ReminderSlip[] = slipData ? dueRowsSorted.map(c => {
    const d = slipData.slips[String(c.customer_id)] || { balance: Number(c.final_balance), papers: [], lastBillMonth: '' };
    const last = remindLast[String(c.customer_id)];
    const english = String(c.name || '').trim();
    return {
      customerId: Number(c.customer_id),
      priority: c.priority,
      name: english,
      nameHindi: c.name_hindi ? cleanOrTransliterateHindi(c.name_hindi, english) : undefined,
      region: c.region_name || '',
      phone: String(c.phone || '').split(/[,/;]+/)[0]?.trim() || '',
      date: slipData.date,
      balance: Number(d.balance),
      lastBillMonth: d.lastBillMonth,
      papers: d.papers || [],
      canSend: !remindBusy && hasMobile(c) && !remindedRecently(last) && Number(d.balance) > minDue,
      stopped: noSend.has(Number(c.customer_id)),
      status: !hasMobile(c) ? 'मोबाइल नंबर नहीं' : last ? `✓ भेजा ${remindDay(last)}` : 'अभी नहीं भेजा',
      statusColor: !hasMobile(c) ? '#64748b' : last ? (remindedThisMonth(last) ? '#128C7E' : '#64748b') : '#c2410c',
      note: noSend.has(Number(c.customer_id)) ? '🚫 "सभी को भेजें" में नहीं जाएगा' : Number(d.balance) <= minDue ? `₹${minDue} या कम बकाया: नहीं भेजा जाएगा` : undefined
    };
  }) : [];
  // The 58mm view shows only the reminders that will really go out. Customers whose whole due is
  // the month left out, or who owe the minimum or less, are counted above the slips instead.
  const slipsToSend = reminderSlips.filter(r => r.balance > minDue);
  const slipsOnlyLatest = reminderSlips.filter(r => r.balance <= 0).length;
  const slipsSmall = reminderSlips.filter(r => r.balance > 0 && r.balance <= minDue).length;
  const slipPageHtml = reminderSlipsPageHtml(slipsToSend, false);

  // Buttons inside the slips tell the screen what was pressed, and how tall the slips are
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const m = e.data || {};
      if (typeof m.dueSlipHeight === 'number') { setSlipHeight(Math.max(120, m.dueSlipHeight)); return; }
      if (!m.dueSlip) return;
      const row = dueRowsSorted.find(c => Number(c.customer_id) === Number(m.id));
      if (!row) return;
      if (m.dueSlip === 'remind') setRemindAsk([row]);
      if (m.dueSlip === 'paid') setPaidFor(row);
      if (m.dueSlip === 'nosend') toggleNoSend(Number(row.customer_id));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
  // Direct Print on the due list: wait for the list to load, then print it
  const [printDueWhenLoaded, setPrintDueWhenLoaded] = useState(false);
  useEffect(() => {
    if (!printDueWhenLoaded || isLoading || !reportData) return;
    // The 58mm slips load after the list: wait for them too
    if (activeReport === 'due_region_summary' && reportData.view === 'customers' && dueView === '58mm' && (slipLoading || !slipData)) return;
    setPrintDueWhenLoaded(false);
    if (isDueCustomerList) printDueListNow(); else printSheet(sheetRef.current, reportData?.report_title || currentMeta.title);
  }, [printDueWhenLoaded, isLoading, reportData, slipLoading, slipData]);

  const handlePrint = () => {
    if (isDueCustomerList) { printDueListNow(); return; }
    if (activeReport === 'bill_print_region' || activeReport === 'bill_print_single' || activeReport === 'bill_paid_report') {
      if (billPrinterType === 'thermal_58mm') {
        printBillsThermal58mm(reportData?.rows || [], billFileTitle, billPrintMode);
      } else if (billPrinterType === 'preprinted_a4') {
        printBillsPreprinted(reportData?.rows || [], billFileTitle, billPrintMode);
      } else {
        printBills4in1(reportData?.rows || [], billFileTitle, billPrintMode);
      }
    } else {
      printSheet(sheetRef.current, reportData?.report_title || currentMeta.title);
    }
  };

  const handleExportCSV = () => {
    if (reportData?.kind === 'table') {
      const lines = tableReportCsv(reportData);
      const csv = '\uFEFF' + lines.map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${activeReport}_${fromDate}_${toDate}.csv`);
      document.body.appendChild(link); link.click(); document.body.removeChild(link);
      return;
    }
    // Customer Detail / MonthWise: one line per paper or month, with the customer on each line
    const flat: any[] | null = Array.isArray(reportData?.customers)
      ? reportData.customers.flatMap((x: any) => (x.rows || []).map((r: any) => ({
        customer_id: x.customer.customer_id, customer: x.customer.name, region: x.customer.region_name, priority: x.customer.priority,
        ...r,
        ...(r.payments ? {
          payment_dates: r.payments.map((p: any) => p.date).join(' / '),
          receipt_nos: r.payments.map((p: any) => p.receipt_no).join(' / ')
        } : {})
      })))
      : null;
    const rows = flat || reportData?.rows;
    if (!rows || rows.length === 0) {
      alert('No data available to export.');
      return;
    }
    const headers = Object.keys(rows[0]).filter(k => typeof rows[0][k] !== 'object');
    const csvContent = [
      headers.join(','),
      ...rows.map((r: any) => headers.map(h => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${activeReport}_${selectedMonth}_${selectedYear}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const currentMeta = REPORT_INFO[activeReport] || { 
    title: activeReport.replace(/_/g, ' ').toUpperCase(), 
    category: 'General Report',
    hasRegion: true,
    hasPeriod: true
  };

  // =========================================================================
  // VIEW 1: AUTHENTIC VB6 REPORT CRITERIA SELECTION DIALOG (screenshot_14.jpg)
  // =========================================================================
  if (viewMode === 'criteria') {
    return (
      <div className="d2-window w-[540px] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl font-tahoma flex flex-col relative select-none text-xs">
        
        {/* VB6 Dialog Titlebar */}
        <div className="d2-title bg-gradient-to-r from-[#0A246A] via-[#3A6EA5] to-[#A6CAF0] text-white px-2 py-1 flex items-center justify-between font-bold">
          <div className="flex items-center gap-1.5">
            <img src="/legacy_images/paper.ico" alt="ico" className="w-4 h-4" onError={(e) => (e.currentTarget.style.display = 'none')} />
            <span className="tracking-wide">{currentMeta.title}</span>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={onClose} className="w-4 h-4 bg-[#ECE9D8] text-black font-bold text-[10px] flex items-center justify-center border border-black hover:bg-red-600 hover:text-white cursor-pointer">✕</button>
          </div>
        </div>

        {/* Form Body */}
        <div className="p-4 bg-[#ECE9D8] space-y-3">
          
          {/* Header Banner */}
          <div className="text-center pb-2 border-b border-[#808080]">
            <h1 className="text-lg font-black text-[#800000] tracking-wide uppercase font-serif">
              {currentMeta.title}
            </h1>
            <p className="text-[11px] text-slate-700 font-sans font-bold">
              {currentMeta.category} • Aryan News Agency [Beawar]
            </p>
          </div>

          {/* Criteria Inputs Box */}
          <div className="space-y-3 bg-[#F0EEE2] p-4 border border-[#808080] shadow-inner text-xs">
            
            {/* Region Dropdown */}
            {(isTable ? tableFilters.includes('region') : (currentMeta.hasRegion || activeReport === 'bill_print_region')) && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Region</label>
                <select 
                  value={regionLocked ? 'all' : selectedRegion}
                  onChange={(e) => setSelectedRegion(e.target.value)}
                  disabled={regionLocked}
                  title={regionLocked ? 'ग्राहक चुना है, इसलिए क्षेत्र नहीं चुन सकते' : undefined}
                  className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="all">{activeReport === 'due_region_summary' ? '-- All Regions (Summary) --'
                    : activeReport === 'cust_detail' || activeReport === 'cust_monthwise' ? '-- एक ग्राहक (ऊपर चुनें) --' : '-- All Regions --'}</option>
                  {activeReport === 'due_region_summary' && <option value="all_list">-- All Regions (Customer List) --</option>}
                  {[...regions]
                    .filter(r => !isHiddenBillRegion(r.region_name || r.name))
                    .sort((a, b) => String(a.region_name || a.name || '').localeCompare(String(b.region_name || b.name || ''), undefined, { numeric: true, sensitivity: 'base' }))
                    .map(r => {
                      const sentInfo = activeReport === 'bill_print_region' ? waRegionStatus[r.region_id || r.id] : undefined;
                      const isSent = !!sentInfo && sentInfo.sent > 0;
                      const reminded = activeReport === 'due_region_summary' ? remindRegions[String(r.region_id || r.id)] || 0 : 0;
                      return (
                        <option key={r.region_id || r.id} value={r.region_id || r.id} style={isSent || reminded ? { color: '#DC2626' } : undefined}>
                          {isSent || reminded ? '● ' : ''}{r.region_name || r.name} (#{r.region_id || r.id}){isSent ? ` - Sent ${sentInfo.sent}/${sentInfo.total}` : ''}{reminded ? ` - Reminder sent ${reminded}` : ''}
                        </option>
                      );
                    })}
                </select>
              </div>
            )}

            {/* WhatsApp status of the selected region */}
            {activeReport === 'bill_print_region' && selectedRegionWa && selectedRegionWa.total > 0 && (
              <div className="flex items-center flex-wrap gap-2 pl-28">
                {selectedRegionWa.sent > 0 && (
                  <span className="px-2.5 py-1 bg-red-600 text-white font-bold rounded">
                    ● Sent on WhatsApp ({selectedRegionWa.sent}/{selectedRegionWa.total})
                  </span>
                )}
                {selectedRegionWa.sent < selectedRegionWa.total && (
                  <button
                    type="button"
                    onClick={handleMarkRegionSent}
                    disabled={isUpdatingWaRegion}
                    title="Record this region's bills as already sent. Nothing is sent to customers."
                    className="px-2.5 py-1 bg-white hover:bg-red-50 border border-red-600 text-red-700 font-bold rounded cursor-pointer disabled:opacity-60 disabled:cursor-default"
                  >
                    Mark as Sent Before
                  </button>
                )}
                {selectedRegionWa.manual > 0 && (
                  <button
                    type="button"
                    onClick={handleUnmarkRegionSent}
                    disabled={isUpdatingWaRegion}
                    title="Remove the manual mark. Real WhatsApp sends stay recorded."
                    className="px-2.5 py-1 bg-[#ECE9D8] hover:bg-white border border-slate-500 text-slate-800 font-bold rounded cursor-pointer disabled:opacity-60 disabled:cursor-default"
                  >
                    Undo Mark
                  </button>
                )}
              </div>
            )}
            {activeReport === 'bill_print_region' && waRegionError && (
              <p role="alert" className="pl-28 font-bold text-amber-800">{waRegionError}</p>
            )}

            {/* Hawker Dropdown */}
            {(isTable ? tableFilters.includes('hawker') : (currentMeta.hasHawker || activeReport.includes('hawker'))) && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Hawker</label>
                <select 
                  value={hawkerGroups.find(g => g.value === selectedHawker || g.ids.includes(selectedHawker.split(',')[0]))?.value || 'all'}
                  onChange={(e) => setSelectedHawker(e.target.value)}
                  className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none"
                >
                  <option value="all">-- All Hawkers --</option>
                  {hawkerGroups.map(g => <option key={g.value} value={g.value}>{g.name}</option>)}
                </select>
              </div>
            )}

            {/* Publication Dropdown */}
            {(isTable ? tableFilters.includes('pub') : currentMeta.hasPub) && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Publication</label>
                <select 
                  value={selectedPub}
                  onChange={(e) => setSelectedPub(e.target.value)}
                  className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none"
                >
                  <option value="all">-- All Publications --</option>
                  {[...publications].filter(p => !(p.is_closed && p.is_permanent))
                    .sort((a, b) => String(a.public_name || a.name || '').localeCompare(String(b.public_name || b.name || ''), undefined, { numeric: true, sensitivity: 'base' }))
                    .map(p => (
                      <option key={p.publica_id || p.id} value={p.publica_id || p.id}>
                        {p.public_name || p.name}
                      </option>
                    ))}
                </select>
              </div>
            )}

            {/* Customer ID / Name Filter for Single Bill Printing with live autocomplete dropdown */}
            {(currentMeta.hasCustId || activeReport === 'bill_print_single' || (isTable && tableFilters.includes('customer'))) && (
              <div className="flex items-center relative">
                <label className="w-28 font-bold text-[#800000] shrink-0">{activeReport === 'cust_detail' || activeReport === 'cust_monthwise' ? 'Customer' : 'Customer ID'}</label>
                <div className="relative flex-1 flex items-center gap-2 max-w-sm">
                  <input 
                    type="text"
                    placeholder="e.g. 24669 or Customer Name..."
                    value={targetCustId}
                    onChange={(e) => handleCustomerSearch(e.target.value)}
                    onFocus={() => {
                      if (targetCustId.trim() && customerSuggestions.length > 0) {
                        setIsCustomerDropdownOpen(true);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (isCustomerDropdownOpen && customerSuggestions.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setHighlightedCustIndex(prev => (prev + 1) % customerSuggestions.length);
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setHighlightedCustIndex(prev => (prev - 1 + customerSuggestions.length) % customerSuggestions.length);
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSelectCustomer(customerSuggestions[highlightedCustIndex]);
                        } else if (e.key === 'Escape' && isCustomerDropdownOpen) {
                          e.preventDefault();
                          setIsCustomerDropdownOpen(false);
                        }
                      }
                    }}
                    className="w-48 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold font-mono outline-none text-xs"
                    autoFocus
                  />
                  {selectedCustName && (
                    <span className="text-xs font-bold text-blue-900 bg-blue-50 px-2 py-0.5 border border-blue-200 rounded truncate">
                      ✓ {selectedCustName}
                    </span>
                  )}

                  {/* Autocomplete suggestions dropdown */}
                  {isCustomerDropdownOpen && customerSuggestions.length > 0 && (
                    <div className="absolute left-0 top-full mt-1 w-80 bg-white border-2 border-[#0A246A] shadow-2xl max-h-56 overflow-y-auto z-50 text-xs">
                      {customerSuggestions.map((cust, idx) => {
                        const isHighlighted = idx === highlightedCustIndex;
                        return (
                          <div 
                            key={cust.customer_id}
                            onClick={() => handleSelectCustomer(cust)}
                            onMouseEnter={() => setHighlightedCustIndex(idx)}
                            className={`px-2.5 py-1.5 cursor-pointer font-bold border-b border-slate-100 flex items-center justify-between text-xs ${
                              isHighlighted ? 'bg-[#0A246A] text-white' : 'hover:bg-blue-50 text-slate-900'
                            }`}
                          >
                            <div className="flex flex-col truncate pr-2">
                              <span className="truncate">{cust.name_eng}</span>
                              {cust.name_hindi && (
                                <span className="text-[10px] text-slate-500 font-normal">
                                  {cust.name_hindi}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] font-mono shrink-0 opacity-80">
                              #{cust.customer_id}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* List reports: date range, collector, publisher */}
            {isTable && tableFilters.includes('dates') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">तारीख</label>
                <div className="flex items-center gap-2 flex-wrap">
                  <DateInput value={fromDate} onValue={v => setFromDate(v)} className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none" />
                  <span className="font-bold">से</span>
                  <DateInput value={toDate} onValue={v => setToDate(v)} className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none" />
                  <span className="font-bold">तक</span>
                </div>
              </div>
            )}
            {isTable && tableFilters.includes('day') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">तारीख</label>
                <DateInput value={dayDate} onValue={v => setDayDate(v)} className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none" />
              </div>
            )}
            {isTable && tableFilters.includes('kind') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">पेपर</label>
                <select value={paperKind} onChange={e => setPaperKind(e.target.value as any)} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="newspaper">अख़बार (Newspaper)</option>
                  <option value="magazine">मैगज़ीन (Magazine)</option>
                  <option value="all">सभी (Newspaper + Magazine)</option>
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('kind') && activeReport === 'hawker_daily_qty' && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">छपाई</label>
                <select value={boxPrint ? 'boxes' : 'table'} onChange={e => setBoxPrint(e.target.value === 'boxes')} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="table">तालिका (एक लाइन में एक हॉकर)</option>
                  <option value="boxes">बॉक्स — विस्तृत (हर हॉकर का अलग बॉक्स, A4)</option>
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('view') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">रिपोर्ट</label>
                <select value={simpleView ? 'simple' : 'detail'} onChange={e => setSimpleView(e.target.value === 'simple')} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="detail">विस्तृत (अखबार, कॉपी, ग्राहक, पता, फ़ोन, प्राथमिकता)</option>
                  <option value="simple">सादा (सिर्फ़ अखबार और ग्राहक का नाम)</option>
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('month') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">महीना</label>
                <select value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)} className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  {['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'].map(mn => <option key={mn} value={mn}>{mn}</option>)}
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('circ') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Circulation</label>
                <select value={circ} onChange={e => setCirc(e.target.value as any)} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="">Morning + Evening</option>
                  <option value="Morning">Morning</option>
                  <option value="Evening">Evening</option>
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('collector') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Collector</label>
                <select value={selectedCollector} onChange={e => { setSelectedCollector(e.target.value); setSelectedBook('all'); setRecFrom(''); setRecTo(''); }} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="all">-- All Collectors --</option>
                  {[...collectors].sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.collect_id} value={c.collect_id}>{c.name}</option>)}
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('book') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">रसीद बुक</label>
                <select value={selectedBook} onChange={e => { setSelectedBook(e.target.value); const m = e.target.value.match(/^(\d+)-(\d+)$/); setRecFrom(m ? m[1] : ''); setRecTo(m ? m[2] : ''); }} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="all">-- सभी बुक --</option>
                  {books.filter(b => (/^\d+$/.test(selectedCollector) ? b.collect_id === Number(selectedCollector) : collectors.some(c => c.collect_id === b.collect_id))).map(b => (
                    <option key={`${b.collect_id}-${b.from}-${b.to}`} value={`${b.from}-${b.to}`}>{b.from} से {b.to}{b.collector_name ? ` (${b.collector_name})` : ''}</option>
                  ))}
                  {/^\d+-\d+$/.test(selectedBook) && !books.some(b => `${b.from}-${b.to}` === selectedBook) && (
                    <option value={selectedBook}>{selectedBook.replace('-', ' से ')} (टाइप किया)</option>
                  )}
                </select>
              </div>
            )}
            {isTable && tableFilters.includes('book') && (
              // Any receipt number range (part of a book, or across books): its receipts and their total
              <div className="flex items-center gap-1">
                <label className="w-28 font-bold text-[#000080] shrink-0">रसीद नं.</label>
                <input value={recFrom} onChange={e => pickReceiptRange(e.target.value, recTo)} inputMode="numeric" placeholder="से" className="w-24 px-1.5 py-1 border border-[#7F9DB9] bg-white font-bold font-mono" />
                <span className="font-bold">–</span>
                <input value={recTo} onChange={e => pickReceiptRange(recFrom, e.target.value)} inputMode="numeric" placeholder="तक" className="w-24 px-1.5 py-1 border border-[#7F9DB9] bg-white font-bold font-mono" />
              </div>
            )}
            {isTable && tableFilters.includes('publisher') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Publisher</label>
                <select value={selectedPublisher} onChange={e => setSelectedPublisher(e.target.value)} className="flex-1 px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none">
                  <option value="all">-- All Publishers --</option>
                  {[...publishersList].sort((a, b) => a.name.localeCompare(b.name)).map(x => <option key={x.publish_id} value={x.publish_id}>{x.name}</option>)}
                </select>
              </div>
            )}

            {/* Period (Month & Year) */}
            {(!isTable && currentMeta.hasPeriod !== false) && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">{activeReport === 'cust_monthwise' ? 'Year' : 'Period'}</label>
                <div className="flex items-center gap-2">
                  {activeReport !== 'cust_monthwise' && <select 
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none"
                  >
                    {['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>}
                  <select 
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(e.target.value)}
                    className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold font-mono outline-none"
                  >
                    {['2026', '2025', '2027'].map(y => (
                      <option key={y} value={y}>{activeReport === 'cust_monthwise' ? `${y}-${String(Number(y) + 1).slice(2)} (April to March)` : y}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Batch Size for 4-in-1 Bill Printing */}
            {(activeReport === 'bill_print_region') && (
              <div className="flex items-center">
                <label className="w-28 font-bold text-[#000080] shrink-0">Print Batch</label>
                <select 
                  value={billBatchLimit}
                  onChange={(e) => setBillBatchLimit(Number(e.target.value))}
                  className="px-2 py-1 border border-[#7F9DB9] bg-white text-black font-bold outline-none"
                >
                  <option value={0}>All Bills in Selected Region (Default)</option>
                  <option value={40}>40 Bills (10 A4 Sheets)</option>
                  <option value={100}>100 Bills (25 A4 Sheets)</option>
                  <option value={200}>200 Bills (50 A4 Sheets)</option>
                  <option value={20}>20 Bills (5 A4 Sheets)</option>
                </select>
              </div>
            )}

            {/* Printer Output Target: 4-in-1 A4 vs 58mm Thermal */}
            {(activeReport === 'bill_print_region' || activeReport === 'bill_print_single') && (
              <div className="flex items-center justify-between p-2 bg-[#E8F4FD] border border-[#7FB5DA] rounded-xs text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-[#000080]">Printer (प्रिंटर):</span>
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold text-slate-800 whitespace-nowrap">
                    <input type="radio" name="billPrinterTypeCriteria" checked={billPrinterType === 'preprinted_a4'} onChange={() => setBillPrinterType('preprinted_a4')} />
                    <span>🗒️ Pre-printed</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold text-slate-800 whitespace-nowrap">
                    <input 
                      type="radio" 
                      name="billPrinterTypeCriteria" 
                      checked={billPrinterType === 'thermal_58mm'} 
                      onChange={() => setBillPrinterType('thermal_58mm')} 
                    />
                    <span>🧾 58mm Thermal</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold text-slate-800 whitespace-nowrap">
                    <input 
                      type="radio" 
                      name="billPrinterTypeCriteria" 
                      checked={billPrinterType === '4in1_a4'} 
                      onChange={() => setBillPrinterType('4in1_a4')} 
                    />
                    <span>📄 4-in-1 A4</span>
                  </label>
                </div>
              </div>
            )}

            {/* Bill Print Format Option: Simple vs Detail (available for BOTH 4-in-1 and 58mm Thermal) */}
            {(activeReport === 'bill_print_region' || activeReport === 'bill_print_single') && (
              <div className="flex items-center justify-between p-2 bg-[#FFF9E6] border border-[#E0C060] rounded-xs text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-[#000080]">Format (बिल प्रारूप):</span>
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold text-slate-800">
                    <input 
                      type="radio" 
                      name="billPrintModeCriteria" 
                      checked={billPrintMode === 'simple'} 
                      onChange={() => setBillPrintMode('simple')} 
                    />
                    <span>📄 Simple (सरल)</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold text-slate-800">
                    <input 
                      type="radio" 
                      name="billPrintModeCriteria" 
                      checked={billPrintMode === 'detail'} 
                      onChange={() => setBillPrintMode('detail')} 
                    />
                    <span>📑 Detail (विस्तृत)</span>
                  </label>
                </div>
              </div>
            )}

          </div>

          {/* Classic Slanted / Beveled VB6 Action Buttons */}
          <div className="flex items-center justify-center gap-3 pt-3 border-t border-[#808080]">
            <button 
              onClick={handleShowPreview}
              className="px-4 py-1 bg-gradient-to-b from-[#E0F7FA] to-[#B2EBF2] hover:from-[#B2EBF2] hover:to-[#80DEEA] border border-[#00838F] shadow-sm transform -skew-x-12 cursor-pointer flex items-center gap-1 text-xs font-bold text-black"
            >
              <span className="transform skew-x-12 flex items-center gap-1">
                🔍 <u>S</u>how Preview
              </span>
            </button>
            <button 
              onClick={() => {
                setViewMode('preview');
                // The due list is printed once it has loaded (see printDueWhenLoaded)
                if (activeReport === 'due_region_summary' && selectedRegion !== 'all') { setPrintDueWhenLoaded(true); return; }
                setTimeout(() => {
                  if (activeReport === 'bill_print_region' || activeReport === 'bill_print_single' || activeReport === 'bill_paid_report') {
                    if (billPrinterType === 'thermal_58mm') {
                      printBillsThermal58mm(reportData?.rows || [], billFileTitle, billPrintMode);
                    } else if (billPrinterType === 'preprinted_a4') {
        printBillsPreprinted(reportData?.rows || [], billFileTitle, billPrintMode);
      } else {
                      printBills4in1(reportData?.rows || [], billFileTitle, billPrintMode);
                    }
                  } else {
                    window.print();
                  }
                }, 800);
              }}
              className="px-4 py-1 bg-gradient-to-b from-[#E0F7FA] to-[#B2EBF2] hover:from-[#B2EBF2] hover:to-[#80DEEA] border border-[#00838F] shadow-sm transform -skew-x-12 cursor-pointer flex items-center gap-1 text-xs font-bold text-black"
            >
              <span className="transform skew-x-12 flex items-center gap-1">
                🖨️ Direct <u>P</u>rint
              </span>
            </button>
            <button 
              onClick={onClose}
              className="px-4 py-1 bg-gradient-to-b from-[#E0F7FA] to-[#B2EBF2] hover:from-[#B2EBF2] hover:to-[#80DEEA] border border-[#00838F] shadow-sm transform -skew-x-12 cursor-pointer flex items-center gap-1 text-xs font-bold text-black"
            >
              <span className="transform skew-x-12 text-red-800 flex items-center gap-1">
                🛑 E<u>x</u>it
              </span>
            </button>
          </div>

        </div>

      </div>
    );
  }

  // =========================================================================
  // VIEW 2: AUTHENTIC CRYSTAL REPORTS 8.5/9.0 VIEWER (frmMultiPgPreview)
  // =========================================================================
  return (
    <div className="d2-window max-w-[1040px] w-full max-h-[88vh] h-[88vh] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl flex flex-col font-tahoma select-none overflow-hidden text-xs">
      {askDueLayout && (
        <div className="fixed inset-0 z-[200] bg-black/30 flex items-center justify-center" onClick={() => setAskDueLayout(false)}>
          <div className="bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl w-[340px]" onClick={e => e.stopPropagation()}>
            <div className="bg-linear-to-r from-[#0A246A] to-[#A6CAF0] text-white px-2 py-0.5 font-bold text-xs">बकाया सूची प्रिंट</div>
            <div className="p-3 space-y-2 text-xs">
              <div className="font-bold">कौन सी सूची छापें?</div>
              <button autoFocus onClick={() => printDueListAs('detail')} className="w-full text-left px-2 py-1.5 bg-white border border-[#808080] hover:bg-blue-50 cursor-pointer">
                <b>D — Detail (पूरी)</b><br /><span className="text-slate-600">राशि, ग्राहक, पता — एक कॉलम (पुरानी)</span>
              </button>
              <button onClick={() => printDueListAs('short')} className="w-full text-left px-2 py-1.5 bg-white border border-[#808080] hover:bg-blue-50 cursor-pointer">
                <b>S — Short (छोटी)</b><br /><span className="text-slate-600">राशि | नाम - मोबाइल — दो कॉलम (नई)</span>
              </button>
              <div className="text-right"><button onClick={() => setAskDueLayout(false)} className="px-3 py-0.5 border border-[#808080] bg-[#ECE9D8] cursor-pointer">Cancel (Esc)</button></div>
            </div>
          </div>
        </div>
      )}
      
      {/* 1. Crystal Reports Classic Title Bar */}
      <div className="d2-title bg-gradient-to-r from-[#0A246A] via-[#3A6EA5] to-[#A6CAF0] text-white px-2 py-1 flex items-center justify-between font-bold shrink-0">
        <div className="flex items-center gap-1.5">
          <img src="/legacy_images/paper.ico" alt="ico" className="w-4 h-4" onError={(e) => (e.currentTarget.style.display = 'none')} />
          <span>Crystal Report Viewer - Aryan News Agency [Beawar] - [{currentMeta.title}]</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onClose} className="w-4 h-4 bg-[#ECE9D8] text-black font-bold text-[10px] flex items-center justify-center border border-black hover:bg-red-600 hover:text-white cursor-pointer">✕</button>
        </div>
      </div>

      {/* 2. Top Toolbar with All 16 Report Selectors & Parameters Button */}
      <div className="bg-[#ECE9D8] border-b border-[#808080] p-1 flex items-center justify-between font-bold gap-2 flex-wrap shrink-0">
        
        <div className="flex items-center gap-2 flex-wrap">
          {/* Back to Parameters Button */}
          <button 
            onClick={() => setViewMode('criteria')}
            className="px-2 py-0.5 bg-white hover:bg-slate-100 border border-[#808080] flex items-center gap-1 cursor-pointer font-bold text-[#000080]"
            title="Open Parameters Selection Dialog"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Parameters</span>
          </button>

          <div className="h-4 w-[1px] bg-[#808080]"></div>

          {/* Quick Switch Report Dropdown */}
          <select 
            value={activeReport}
            onChange={(e) => {
              setActiveReport(e.target.value);
              setCurrentPage(1);
            }}
            className="px-2 py-0.5 border border-[#808080] bg-white font-bold text-black outline-none text-xs max-w-[280px]"
          >
            <optgroup label="1. Customer Reports">
              <option value="cust_detail">Customer Detail</option>
              <option value="cust_monthwise">Customer MonthWise Detail</option>
            </optgroup>
            <optgroup label="2. Discontinue Reports">
              <option value="discontinue_datewise">Discontinue Date Wise</option>
              <option value="discontinue_hawkerwise">Discontinue Hawker Wise With Address</option>
            </optgroup>
            <optgroup label="3. Purchase Reports">
              <option value="purchase_datewise">Purchase Date Wise Report</option>
              <option value="purchase_publisherwise">Purchase Publisher Wise</option>
            </optgroup>
            <optgroup label="4. Counter Sale Reports">
              <option value="countersale_datewise">Counter Sale Date Wise</option>
              <option value="countersale_pubwise">Counter Sale Publication Wise</option>
            </optgroup>
            <optgroup label="5. Retail Customer Sale">
              <option value="retailsale_region_datewise">Retail Sale Region Date Wise Report</option>
            </optgroup>
            <optgroup label="6. Receipt Reports">
              <option value="receipt_nowise">Receipt Number Wise Report</option>
            </optgroup>
            <optgroup label="7. Hawker Wise Reports">
              <option value="hawker_daily_qty">Quantity of Newspaper and Magazine</option>
            </optgroup>
            <optgroup label="8. Outstanding Reports">
              <option value="dues_ledger">Customer Outstanding Dues Ledger</option>
              <option value="previous_dues_wise">Previous Dues Wise Report</option>
              <option value="due_region_summary">Due Region Wise Summary</option>
              <option value="collection_agent_dues">Collection Agent Report</option>
            </optgroup>
            <optgroup label="9. Sale Reports">
              <option value="consolidated_sale">Consolidated Sale Report</option>
              <option value="daily_sale">Sale Report</option>
            </optgroup>
            <optgroup label="10. Publication Daily Report">
              <option value="region_pub_daily">Region Wise Publication Report</option>
              <option value="region_start_end">Region-Wise Start End Report</option>
              <option value="cust_choose_pub">Hawker/Region Newspapers Report</option>
              <option value="circ_type_pub">Circulation Type Publication Report</option>
              <option value="cust_pub_starting">Customer Publication Starting</option>
            </optgroup>
            <optgroup label="11. Bill Printing & Payment Status">
              <option value="bill_print_region">Region Wise Bill Printing</option>
              <option value="bill_print_single">Single Bill Printing</option>
              <option value="bill_paid_report">Bill Paid Report (सशुल्क / Paid Bills)</option>
            </optgroup>
            <optgroup label="12-16. Operational Reports">
              <option value="hawker_cust_priority">Hawker&apos;s Customer Priority</option>
              <option value="sticker_printing">Sticker Printing</option>
              <option value="collection_datewise">Collection Datewise</option>
            </optgroup>
          </select>

          <div className="h-4 w-[1px] bg-[#808080]"></div>

          {/* Bill Printing Target & Format Switcher in Top Bar */}
          {activeReport.includes('bill_print') && (
            <div className="flex items-center gap-1.5">
              {/* Target: 4-in-1 vs 58mm Thermal */}
              <div className="flex items-center bg-white p-0.5 border border-[#808080] rounded-xs text-[11px]">
                <button
                  type="button"
                  onClick={() => setBillPrinterType('preprinted_a4')}
                  className={`px-2 py-0.5 font-bold cursor-pointer transition-colors ${billPrinterType === 'preprinted_a4' ? 'bg-amber-600 text-white' : 'text-slate-700 hover:bg-slate-100'}`}
                  title="Values only, for the shop's pre-printed 4-in-1 sheets"
                >
                  🗒️ Pre-printed
                </button>
                <button
                  type="button"
                  onClick={() => setBillPrinterType('thermal_58mm')}
                  className={`px-2 py-0.5 font-bold cursor-pointer transition-colors ${
                    billPrinterType === 'thermal_58mm'
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                  title="58mm (203 DPI) Thermal Receipt Roll"
                >
                  🧾 58mm Thermal
                </button>
                <button
                  type="button"
                  onClick={() => setBillPrinterType('4in1_a4')}
                  className={`px-2 py-0.5 font-bold cursor-pointer transition-colors ${
                    billPrinterType === '4in1_a4'
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                  title="4-in-1 A4 Sheet Layout"
                >
                  📄 4-in-1 (A4)
                </button>
              </div>

              {/* Simple vs Detail (available for BOTH 4-in-1 and 58mm Thermal) */}
              <div className="flex items-center bg-white p-0.5 border border-[#808080] rounded-xs text-[11px]">
                <button
                  type="button"
                  onClick={() => setBillPrintMode('simple')}
                  className={`px-2 py-0.5 font-bold cursor-pointer transition-colors ${
                    billPrintMode === 'simple'
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                  title="Simple Print: Delivery is merged directly into publication prices"
                >
                  Simple
                </button>
                <button
                  type="button"
                  onClick={() => setBillPrintMode('detail')}
                  className={`px-2 py-0.5 font-bold cursor-pointer transition-colors ${
                    billPrintMode === 'detail'
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                  title="Detail Print: Delivery charge is shown separately in the summary box"
                >
                  Detail
                </button>
              </div>
            </div>
          )}

          {activeReport.includes('bill_print') && <div ref={setBillBarSlot} className="contents" />}

          {/* Action Buttons (bill printing has its own Print and Print All in the bill buttons) */}
          {!activeReport.includes('bill_print') && (
          <button 
            onClick={handlePrint}
            className={`px-2 py-0.5 border flex items-center gap-1 cursor-pointer font-bold ${
              activeReport.includes('bill_print') 
                ? billPrinterType === 'thermal_58mm'
                  ? 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-900 shadow-xs'
                  : 'bg-blue-700 hover:bg-blue-800 text-white border-blue-900 shadow-xs' 
                : 'bg-white hover:bg-slate-100 border-[#808080]'
            }`}
            title={activeReport.includes('bill_print') 
              ? billPrinterType === 'thermal_58mm'
                ? 'Print 58mm Thermal Bills / Save as 58mm PDF'
                : `Print 4-in-1 A4 Sheets / Save PDF (${billPrintMode === 'simple' ? 'Simple' : 'Detail'})` 
              : "Print Report (Ctrl+P)"}
          >
            <Printer className={`w-3.5 h-3.5 ${activeReport.includes('bill_print') ? 'text-white' : 'text-blue-900'}`} />
            <span>
              {activeReport.includes('bill_print') 
                ? billPrinterType === 'thermal_58mm'
                  ? 'Print 58mm Thermal'
                  : `Print ${billPrinterType === 'preprinted_a4' ? 'Pre-printed' : '4 in 1'} A4 (${billPrintMode === 'simple' ? 'Simple' : 'Detail'})` 
                : 'Print'}
            </span>
          </button>
          )}

          <button 
            onClick={handleExportCSV}
            className="px-2 py-0.5 bg-white hover:bg-slate-100 border border-[#808080] flex items-center gap-1 cursor-pointer"
            title="Export CSV"
          >
            <Download className="w-3.5 h-3.5 text-emerald-800" />
            <span>Export</span>
          </button>

          <button 
            onClick={fetchReport}
            className="px-2 py-0.5 bg-white hover:bg-slate-100 border border-[#808080] flex items-center gap-1 cursor-pointer"
            title="Refresh Report Data"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-slate-700 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <div className="h-4 w-[1px] bg-[#808080]"></div>

          {/* Zoom Buttons */}
          <button 
            onClick={() => setZoomLevel(prev => Math.min(150, prev + 15))}
            className="px-1.5 py-0.5 bg-white hover:bg-slate-100 border border-[#808080] cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-mono">{zoomLevel}%</span>
          <button 
            onClick={() => setZoomLevel(prev => Math.max(75, prev - 15))}
            className="px-1.5 py-0.5 bg-white hover:bg-slate-100 border border-[#808080] cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Page Nav */}
        <div className={`flex items-center gap-2 ${isBillView ? 'hidden' : ''}`}>
          <button 
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            className="px-1.5 py-0.5 bg-white border border-[#808080] cursor-pointer disabled:opacity-40"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[11px]">Page {currentPage} of {totalPages}</span>
          <button 
            disabled={currentPage >= totalPages}
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            className="px-1.5 py-0.5 bg-white border border-[#808080] cursor-pointer disabled:opacity-40"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

      </div>

      {/* 3. Filter Bar */}
      <div className="bg-[#F0EEE2] border-b border-[#808080] px-2 py-1 flex items-center gap-3 text-xs flex-wrap font-sans shrink-0">
        
        {/* Active Criteria Badge */}
        {activeReport === 'cust_monthwise' ? (
          <div className="flex items-center gap-1 font-bold text-slate-700">
            <span>Year:</span>
            <span className="bg-white px-1.5 py-0.5 border border-[#808080] font-mono text-[#000080]">
              April {selectedYear} to March {Number(selectedYear) + 1}
            </span>
          </div>
        ) : isTable ? (reportData?.subtitle ? (
          <div className="flex items-center gap-1 font-bold text-slate-700">
            <span>Period:</span>
            <span className="bg-white px-1.5 py-0.5 border border-[#808080] font-mono text-[#000080]">{reportData.subtitle}</span>
          </div>
        ) : null) : currentMeta.hasPeriod !== false && (
          <div className="flex items-center gap-1 font-bold text-slate-700">
            <span>Period:</span>
            <span className="bg-white px-1.5 py-0.5 border border-[#808080] font-mono text-[#000080]">
              {selectedMonth} {selectedYear}
            </span>
          </div>
        )}

        {selectedRegion !== 'all' && (
          <div className="flex items-center gap-1 font-bold text-slate-700">
            <span>Region:</span>
            <span className="bg-white px-1.5 py-0.5 border border-[#808080] text-emerald-800">
              {/* A typed bill search looks in every region, so say so instead of the region still selected */}
              {isBillView && searchQuery.trim()
                ? 'All regions (search)'
                : regions.find(r => String(r.region_id) === String(selectedRegion))?.region_name || `#${selectedRegion}`}
            </span>
          </div>
        )}

        {selectedHawker !== 'all' && (
          <div className="flex items-center gap-1 font-bold text-slate-700">
            <span>Hawker:</span>
            <span className="bg-white px-1.5 py-0.5 border border-[#808080] text-blue-900">
              {hawkerGroups.find(g => g.ids.includes(selectedHawker.split(',')[0]))?.name || `#${selectedHawker}`}
            </span>
          </div>
        )}

        {/* Live Search */}
        <div className="flex items-center gap-1 ml-auto">
          <Search className="w-3.5 h-3.5 text-slate-500" />
          <input 
            type="text" 
            placeholder="Search within report..."
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
            className="px-1.5 py-0.5 border border-[#808080] bg-white text-[11px] w-44 outline-none"
          />
        </div>

      </div>

      {/* 4. Main Crystal Reports Canvas Area */}
      <div className="flex-1 bg-[#525659] p-4 overflow-auto flex justify-center items-start">
        
        {/* Printable Paper Canvas (A4 sheet or auto-fit for 58mm thermal preview) */}
        <div 
          ref={sheetRef}
          className={`bg-white shadow-[0_4px_25px_rgba(0,0,0,0.6)] font-serif text-black border border-slate-300 transition-all duration-150 ${
            activeReport.includes('bill_print') && billPrinterType === 'thermal_58mm'
              ? 'p-3 min-h-0 w-auto'
              : isBillView ? 'p-2 min-h-0' : 'p-8 min-h-[900px]'
          }`}
          style={{ 
            width: activeReport.includes('bill_print') && billPrinterType === 'thermal_58mm'
              ? 'auto'
              : '880px',
            fontSize: '11px',
            // Zoom enlarges or shrinks everything on the page, tables and text alike
            zoom: zoomLevel / 100
          }}
        >
          
          {/* Header (the box sheet has only the firm's name and the day, to leave the page for the boxes) */}
          {isBillView ? null : isTable && (reportData?.layout === 'boxes' || reportData?.plainHeader) ? (
            <div className="flex items-end justify-between pb-0.5 border-b-2 border-black leading-none">
              <h1 className="text-xl font-black tracking-wider uppercase leading-none">{firm.name}</h1>
              <span className="text-base font-black font-sans leading-none">{reportData?.subtitle || ''}</span>
            </div>
          ) : (
          <div className="text-center pb-3 border-b-2 border-black space-y-1">
            <h1 className="text-xl font-black tracking-wider uppercase">{firm.name}</h1>
            <p className="text-[11px] text-slate-700 font-sans font-bold">{firm.address} • WhatsApp: {firm.whatsapp} • Ph: {firm.phone}</p>
            <h2 className="text-sm font-black text-[#000080] underline tracking-wide uppercase pt-1 font-sans">
              {(isTable ? reportData?.title : reportData?.report_title) || currentMeta.title}
            </h2>
            <div className="flex justify-between text-[10px] font-sans font-bold text-slate-600 pt-1">
              <span>Date: {printDateStr}</span>
              {activeReport === 'cust_monthwise' ? <span>Year: April {selectedYear} to March {Number(selectedYear) + 1}</span>
                : isTable ? <span>{reportData?.subtitle || ''}</span>
                : currentMeta.hasPeriod !== false && <span>Financial Period: {selectedMonth} {selectedYear}</span>}
              {!isTable && <span>Page: {currentPage} of {totalPages}</span>}
            </div>
            {reportData?.report_note && (
              <div className="text-[11px] font-sans font-bold text-[#8B0000] bg-[#FFF8DC] border border-[#E0C060] px-2 py-1 inline-block">
                {reportData.report_note}
              </div>
            )}
          </div>
          )}

          {isLoading ? (
            <div className="p-16 text-center text-slate-500 font-sans">
              <RefreshCw className="w-8 h-8 mx-auto animate-spin mb-2 text-blue-900" />
              <span>Loading authentic report data from database...</span>
            </div>
          ) : errorMessage ? (
            <div className="p-10 my-8 max-w-xl mx-auto bg-[#FFF5F5] border-2 border-red-500 rounded shadow-md text-center font-sans">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-3 font-bold text-2xl border border-red-300">
                ✕
              </div>
              <h3 className="text-base font-bold text-red-800 mb-2">
                Bill Not Generated Yet!
              </h3>
              <p className="text-xs text-red-700 leading-relaxed font-semibold">
                {errorMessage}
              </p>
              <div className="mt-4 p-2.5 bg-white border border-red-200 rounded text-[11px] text-slate-700 text-left">
                <strong>How to fix:</strong>
                <ol className="list-decimal ml-4 mt-1 space-y-1">
                  <li>Go to <strong>Process &rarr; Bill Generation</strong>.</li>
                  <li>Select Month: <strong>{selectedMonth}</strong>, Financial Year: <strong>{selectedYear}</strong>.</li>
                  <li>Click <strong>Execute Process</strong> to compute &amp; save bills to database.</li>
                  <li>Then return to <strong>Reports &rarr; Bill Printing</strong> to preview or print.</li>
                </ol>
              </div>
            </div>
          ) : isTable ? (
            reportData?.kind === 'table' && reportData.type === activeReport
              ? <div className={reportData.layout === 'boxes' || reportData.plainHeader ? 'pt-1' : 'pt-3'}><TableReportView data={reportData} /></div>
              : <div className="p-16 text-center text-slate-500 font-sans">रिपोर्ट बन रही है…</div>
          ) : !reportData || ((activeReport === 'cust_detail' || activeReport === 'cust_monthwise')
            ? !Array.isArray(reportData.customers) || reportData.customers.length === 0
            : !Array.isArray(reportData.rows) || reportData.rows.length === 0) ? (
            <div className="p-16 text-center text-slate-500 font-sans">
              No matching records found for the selected criteria.
            </div>
          ) : (
            <div className="pt-3 font-sans">
              
              {/* ========================================================================= */}
              {/* REPORT 1: BILL PRINTING (4-IN-1 A4 or 58mm THERMAL 203 DPI) */}
              {/* ========================================================================= */}
              {(activeReport === 'bill_print_region' || activeReport === 'bill_print_single') && (
                billPrinterType === 'thermal_58mm' ? (
                  <BillThermalPreview 
                    bills={reportData.rows || []} 
                    title={billFileTitle}
                    zoomLevel={zoomLevel}
                    initialPrintMode={billPrintMode}
                    onBillsSent={handleBillsSent}
                    toolbarSlot={billBarSlot}
                  />
                ) : (
                  <Bill4in1Preview
                    bills={reportData.rows || []} 
                    title={billFileTitle} 
                    zoomLevel={zoomLevel} 
                    initialPrintMode={billPrintMode}
                    toolbarSlot={billBarSlot}
                    preprinted={billPrinterType === 'preprinted_a4'}
                  />
                )
              )}

              {/* ========================================================================= */}
              {/* REPORT 1B: BILL PAID REPORT (UPI / ONLINE CONFIRMATION TABLE) */}
              {/* ========================================================================= */}
              {activeReport === 'bill_paid_report' && (
                <div className="space-y-3">
                  <div className="bg-emerald-50 border border-emerald-300 p-2 text-xs font-bold text-emerald-900 flex justify-between items-center rounded-xs">
                    <span>✓ Bill Payments Verified & Received</span>
                    <span>Total Received: <span className="font-mono text-sm font-black">₹{Number(reportData.total_received || 0).toFixed(2)}</span> ({reportData.total_rows || 0} payments)</span>
                  </div>
                  <table className="w-full text-xs border-collapse border border-black bg-white">
                    <thead>
                      <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                        <th className="p-1.5 text-center border-r border-black w-14">Ac.No</th>
                        <th className="p-1.5 text-left border-r border-black">Customer Name</th>
                        <th className="p-1.5 text-center border-r border-black w-24">Phone</th>
                        <th className="p-1.5 text-center border-r border-black w-20">Bill No</th>
                        <th className="p-1.5 text-center border-r border-black w-28">Payment Date</th>
                        <th className="p-1.5 text-center border-r border-black w-24">Time</th>
                        <th className="p-1.5 text-center border-r border-black w-24">Mode</th>
                        <th className="p-1.5 text-right border-r border-black w-24 font-black">Paid (₹)</th>
                        <th className="p-1.5 text-right border-r border-black w-24">Remaining Due</th>
                        <th className="p-1.5 text-center w-20">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.rows.map((r: any, idx: number) => (
                        <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                          <td className="p-1.5 text-center border-r border-slate-300 font-mono font-bold text-blue-900">#{r.customer_id}</td>
                          <td className="p-1.5 border-r border-slate-300 font-bold text-blue-950">
                            <div>{r.customer_name}</div>
                            {r.customer_hindi && <div className="text-[10px] text-slate-500 font-normal">{r.customer_hindi}</div>}
                          </td>
                          <td className="p-1.5 text-center border-r border-slate-300 font-mono">{r.phone || '---'}</td>
                          <td className="p-1.5 text-center border-r border-slate-300 font-mono font-bold text-purple-900">#{r.bill_no}</td>
                          <td className="p-1.5 text-center border-r border-slate-300 font-mono font-bold">{r.payment_date}</td>
                          <td className="p-1.5 text-center border-r border-slate-300 font-mono text-slate-700">{r.payment_time}</td>
                          <td className="p-1.5 text-center border-r border-slate-300 font-bold text-slate-800">
                            <span className="px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded-xs text-[10px] uppercase">
                              {r.payment_mode}
                            </span>
                          </td>
                          <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold text-emerald-800">
                            ₹{Number(r.paid_amount || 0).toFixed(2)}
                          </td>
                          <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold text-slate-700">
                            ₹{Number(r.net_balance || 0).toFixed(2)}
                          </td>
                          <td className="p-1.5 text-center font-bold">
                            <span className="px-1.5 py-0.5 bg-emerald-600 text-white rounded-xs text-[10px] shadow-xs">
                              PAID ✓
                            </span>
                          </td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                        <td colSpan={7} className="p-2 text-left uppercase border-r border-black font-black">
                          Total Payments Received:
                        </td>
                        <td className="p-2 text-right font-mono text-sm text-emerald-900 border-r border-black font-black">
                          ₹{Number(reportData.total_received || 0).toFixed(2)}
                        </td>
                        <td colSpan={2}></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              {/* ========================================================================= */}
              {/* REPORT 2: HAWKER DAILY QUANTITY OF NEWSPAPER / MAGAZINE MATRIX */}
              {/* ========================================================================= */}
              {(activeReport === 'hawker_daily_qty' || activeReport === 'hawker_magazine_qty') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-10">S.No</th>
                      <th className="p-1 text-left border-r border-black">Hawker / Distributor</th>
                      {(reportData.target_pubs || []).map((tp: any) => (
                        <th key={tp.publica_id} className="p-1 text-right border-r border-black">
                          {tp.name}
                        </th>
                      ))}
                      <th className="p-1 text-right font-black w-24">Total Copies</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any, idx: number) => (
                      <tr key={r.hawker.hawker_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">{(currentPage - 1) * 50 + idx + 1}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">
                          {r.hawker.name || `Hawker #${r.hawker.hawker_id}`}
                        </td>
                        {(reportData.target_pubs || []).map((tp: any) => (
                          <td key={tp.publica_id} className="p-1 border-r border-slate-300 text-right font-mono">
                            {r.counts[tp.publica_id] || '-'}
                          </td>
                        ))}
                        <td className="p-1 text-right font-mono font-black text-slate-900 bg-slate-50">
                          {r.total}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={2} className="p-1.5 text-left uppercase border-r border-black">
                        Total Distribution Copies:
                      </td>
                      {(reportData.target_pubs || []).map((tp: any) => (
                        <td key={tp.publica_id} className="p-1.5 text-right font-mono border-r border-black">
                          {reportData.pub_totals?.[tp.publica_id] || 0}
                        </td>
                      ))}
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">
                        {reportData.grand_total}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 3: CUSTOMER OUTSTANDING DUES LEDGER */}
              {/* ========================================================================= */}
              {(activeReport === 'dues_ledger' || activeReport === 'previous_dues_wise' || activeReport === 'advance_list') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Address / Area</th>
                      <th className="p-1 text-center border-r border-black w-20">Region</th>
                      <th className="p-1 text-right border-r border-black w-24">Due Amt (₹)</th>
                      <th className="p-1 text-right border-r border-black w-20">Adv (₹)</th>
                      <th className="p-1 text-right font-black w-24">Net Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((c: any) => (
                      <tr key={c.customer_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold">#{c.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">
                          <div>{c.name}</div>
                          {c.name_hindi && <div className="text-[10px] text-slate-600 font-sans">{cleanOrTransliterateHindi(c.name_hindi, c.name)}</div>}
                        </td>
                        <td className="p-1 border-r border-slate-300 text-slate-700 truncate max-w-[220px]">{c.address}</td>
                        <td className="p-1 border-r border-slate-300 text-center text-slate-600 text-[10px]">{c.region_name}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono text-red-900 font-bold">
                          ₹{Number(c.due_amount).toFixed(2)}
                        </td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono text-emerald-800">
                          ₹{Number(c.advance).toFixed(2)}
                        </td>
                        <td className="p-1 text-right font-mono font-black text-slate-900">
                          ₹{Number(c.net_balance).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={4} className="p-1.5 text-left uppercase border-r border-black">
                        Report Total ({reportData.total_rows} Customers):
                      </td>
                      <td className="p-1.5 text-right font-mono border-r border-black text-red-900">
                        ₹{Number(reportData.total_due || 0).toFixed(2)}
                      </td>
                      <td className="p-1.5 text-right font-mono border-r border-black text-emerald-800">
                        ₹{Number(reportData.total_advance || 0).toFixed(2)}
                      </td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">
                        ₹{Number(reportData.net_total || 0).toFixed(2)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 4: DUE REGION WISE SUMMARY */}
              {/* ========================================================================= */}
              {activeReport === 'due_region_summary' && reportData.view === 'customers' && (() => {
                const dueRows = reportData.rows.filter((c: any) => isDue(c.final_balance));
                const picked = dueRows.filter((c: any) => remindPicked.has(c.customer_id));
                const allPicked = dueRows.length > 0 && picked.length === dueRows.length;
                return (
                <>
                <div className="print:hidden mb-2 p-2 border border-[#25D366] bg-[#F0FFF4] flex flex-wrap items-center gap-2 text-xs">
                  <div className="w-full flex items-center gap-2 pb-1 border-b border-[#B2E5C4]">
                    <span className="font-bold text-slate-700">दिखाएँ:</span>
                    {(['58mm', 'list'] as const).map(v => (
                      <button
                        key={v}
                        onClick={() => setDueView(v)}
                        className={`px-3 py-0.5 font-bold border cursor-pointer ${dueView === v ? 'bg-[#0A246A] text-white border-black' : 'bg-white text-[#0A246A] border-[#0A246A]'}`}
                      >
                        {v === '58mm' ? '58mm स्लिप' : 'लिस्ट'}
                      </button>
                    ))}
                    <span className="text-slate-600">प्रिंट भी इसी तरह होगा।</span>
                  </div>
                  <span className="font-bold text-[#075E54]">WhatsApp भुगतान रिमाइंडर:</span>
                  <button
                    disabled={remindBusy || dueRows.length === 0}
                    onClick={() => setRemindAsk(dueRows.filter((c: any) => !noSend.has(Number(c.customer_id))))}
                    className="px-2 py-1 bg-[#25D366] hover:bg-[#1EBE5A] disabled:opacity-50 text-white font-bold border border-[#128C7E] cursor-pointer"
                  >
                    सभी बकाया वालों को भेजें ({dueRows.filter((c: any) => hasMobile(c) && !noSend.has(Number(c.customer_id))).length} मोबाइल)
                  </button>
                  <button
                    disabled={remindBusy || picked.length === 0}
                    onClick={() => setRemindAsk(picked)}
                    className="px-2 py-1 bg-white hover:bg-green-50 disabled:opacity-50 text-[#075E54] font-bold border border-[#128C7E] cursor-pointer"
                  >
                    चुने हुओं को भेजें ({picked.length})
                  </button>
                  {(() => {
                    // Every due customer in exactly one group, so the groups add up to the total (Rahul, 9 Dec 2026)
                    const slipBal = new Map(reminderSlips.map(r => [Number(r.customerId), Number(r.balance)]));
                    let sentN = 0, leftN = 0, noMob = 0, small = 0, stopped = 0;
                    for (const c of dueRows) {
                      if (noSend.has(Number(c.customer_id))) { stopped++; continue; }
                      if (!hasMobile(c)) { noMob++; continue; }
                      if (remindedThisMonth(remindLast[String(c.customer_id)])) { sentN++; continue; }
                      const bal = slipBal.get(Number(c.customer_id)) ?? Number(c.final_balance);
                      if (bal <= minDue) small++; else leftN++;
                    }
                    const box = (label: string, n: number, color: string, title: string) => (
                      <span title={title} className="px-2 py-0.5 border bg-white" style={{ borderColor: color }}>
                        {label} <b style={{ color }} className="text-sm">{n}</b>
                      </span>
                    );
                    return (
                      <div className="w-full flex flex-wrap items-center gap-1.5">
                        {box('कुल बकाया ग्राहक', dueRows.length, '#0A246A', 'इस लिस्ट के सभी बकाया वाले ग्राहक')}
                        <span>=</span>
                        {box('✓ इस महीने भेजा', sentN, '#128C7E', 'इस महीने रिमाइंडर जा चुका')}
                        <span>+</span>
                        {box('⏳ बाकी (भेजना है)', leftN, '#c2410c', 'मोबाइल है, अभी नहीं भेजा — "सभी बकाया वालों को भेजें" से जाएगा')}
                        <span>+</span>
                        {box('📵 मोबाइल नहीं', noMob, '#64748b', 'ग्राहक के Phone में 10 अंक का मोबाइल नंबर नहीं — Customer Master में डालें')}
                        <span>+</span>
                        {box(`₹${minDue} या कम`, small, '#64748b', `बकाया ₹${minDue} या कम: रिमाइंडर नहीं भेजा जाता`)}
                        <span>+</span>
                        {box('🚫 रोके गए', stopped, '#7c3aed', '"सभी को भेजें" में नहीं जाते (जैसे संस्था, जिन्हें 3-4 महीने में बिल जाता है) — लिस्ट में "चालू करें" से वापस')}
                      </div>
                    );
                  })()}
                  {remindStatus && <span className="w-full whitespace-pre-line font-bold text-slate-800">{remindStatus}</span>}
                  <div className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 border-t border-[#B2E5C4] text-slate-800">
                    {remindOpts?.latest_month && (
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={leaveLatest} onChange={e => setLeaveLatest(e.target.checked)} />
                        {HINDI_MONTH[remindOpts.latest_month] || remindOpts.latest_month} का बिल छोड़ें (अभी भेजा गया बिल रिमाइंडर में न जोड़ें)
                      </label>
                    )}
                    <label className="flex items-center gap-1">
                      बकाया ₹
                      <input
                        type="number"
                        min={0}
                        value={minDue}
                        onChange={e => setMinDue(Math.max(0, Number(e.target.value) || 0))}
                        className="w-16 px-1 border border-[#7F9DB9] bg-white"
                      />
                      से ज़्यादा हो तभी भेजें
                    </label>
                    <span className="text-slate-600">एक नंबर पर {REMINDER_GAP_DAYS} दिन में एक ही रिमाइंडर जाएगा।</span>
                  </div>
                  <div className="w-full text-[11px] text-[#5C4400] bg-[#FFF8DC] border border-[#E0C060] px-2 py-1">
                    बकाया वेबसाइट के डेटा से है। आखिरी रसीद:{' '}
                    <b>{remindOpts?.last_receipt ? `${shortDate(remindOpts.last_receipt.date)} (#${remindOpts.last_receipt.customer_id}, ₹${reminderAmount(remindOpts.last_receipt.amount)})` : '-'}</b>
                    {' '}· आखिरी रिस्टोर:{' '}
                    <b>{remindOpts?.restored ? new Date(remindOpts.restored.at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '-'}</b>
                    {' '}— पुराने सॉफ्टवेयर में डाली रसीदें यहाँ आने से पहले रिमाइंडर न भेजें।
                  </div>
                </div>
                {/* 58mm: each customer's reminder slip, as it is printed and sent on WhatsApp */}
                {dueView === '58mm' && (
                  <div className="print:hidden">
                    {slipLoading && <div className="p-3 text-center text-xs text-slate-600">रिमाइंडर स्लिप बन रही हैं...</div>}
                    {!slipLoading && slipData && (
                      <div className="mb-2 px-2 py-1 text-[12px] bg-white border border-slate-300 text-slate-800">
                        <b>{slipsToSend.length}</b> ग्राहकों को रिमाइंडर जाएगा (नीचे उनकी स्लिप)।
                        {slipsOnlyLatest > 0 && <> {' '}<b>{slipsOnlyLatest}</b> का बकाया सिर्फ़ {HINDI_MONTH[leaveOut] || leaveOut} का बिल है, इसलिए उन्हें नहीं।</>}
                        {slipsSmall > 0 && <> {' '}<b>{slipsSmall}</b> का बकाया ₹{minDue} या कम है।</>}
                        {' '}सबका पूरा बकाया देखने के लिए &quot;लिस्ट&quot; चुनें।
                      </div>
                    )}
                    <iframe
                      title="रिमाइंडर स्लिप"
                      srcDoc={slipPageHtml}
                      style={{ width: '100%', height: slipHeight, border: 0, background: '#f1f5f9' }}
                    />
                  </div>
                )}
                {/* List: Amt, Customer, Address as printed, with Priority on screen only */}
                {dueView === 'list' && (() => {
                  // All regions: region by region, each in priority order, with the region as a heading
                  const allRegions = selectedRegion === 'all_list';
                  const listRows = [...dueRows].sort(allRegions ? byRegionThenPriority : byPriority);
                  const regionCount = (name: string) => listRows.filter((x: any) => x.region_name === name).length;
                  const regionSum = (name: string) => dueTotal(listRows.filter((x: any) => x.region_name === name).map((x: any) => x.final_balance));
                  const total = dueTotal(listRows.map((c: any) => c.final_balance));
                  return (
                <div>
                  {/* As wide as the table (long addresses), so the white sheet is always behind all of it */}
                  <div className="bg-white border border-slate-300 shadow-sm px-3 py-2 font-sans w-fit min-w-full">
                    <table className="w-full text-[13px] border-collapse">
                      <thead>
                        <tr className="border-b-2 border-black text-[12px]">
                          <th className="print:hidden p-1 w-6 text-center">
                            <input
                              type="checkbox"
                              title="सभी बकाया वाले चुनें"
                              checked={allPicked}
                              onChange={() => setRemindPicked(allPicked ? new Set() : new Set(dueRows.map((c: any) => c.customer_id)))}
                            />
                          </th>
                          <th className="p-1 w-20 text-right">Amt.</th>
                          <th className="p-1 text-left">Customer</th>
                          <th className="p-1 text-left">Address</th>
                          <th className="print:hidden p-1 w-16 text-right">Priority</th>
                          <th className="print:hidden p-1 w-32 text-center">रिमाइंडर / पेमेंट</th>
                        </tr>
                      </thead>
                      <tbody>
                        {listRows.map((c: any, i: number) => {
                          const english = String(c.name || '').trim();
                          const hindi = c.name_hindi ? cleanOrTransliterateHindi(c.name_hindi, english) : '';
                          const tag = hindi ? english.split(/\s+/).pop() : '';
                          const newRegion = allRegions && (i === 0 || listRows[i - 1].region_name !== c.region_name);
                          return (
                          <React.Fragment key={c.customer_id}>
                          {newRegion && (
                            <tr className="bg-[#0A246A] text-white">
                              <td colSpan={6} className="px-2 py-1.5 font-black text-[15px]">
                                {c.region_name || '-'}
                                <span className="ml-3 text-[12px] font-bold text-blue-100">ग्राहक: {regionCount(c.region_name)} · बकाया: {regionSum(c.region_name)}</span>
                              </td>
                            </tr>
                          )}
                          <tr className={`border-b border-slate-300 hover:bg-yellow-50 ${noSend.has(Number(c.customer_id)) ? 'bg-violet-50' : ''}`}>
                            <td className="print:hidden p-1 text-center">
                              <input
                                type="checkbox"
                                checked={remindPicked.has(c.customer_id)}
                                onChange={() => setRemindPicked(prev => {
                                  const next = new Set(prev);
                                  if (next.has(c.customer_id)) next.delete(c.customer_id); else next.add(c.customer_id);
                                  return next;
                                })}
                              />
                            </td>
                            <td className="p-1 text-right font-black text-[14px]">{Math.round(Number(c.final_balance))}</td>
                            <td className="p-1 font-semibold text-black">
                              {hindi || english}
                              {tag && <span className="ml-1 text-[10px] font-normal text-slate-600">{tag}</span>}
                              <span className="print:hidden ml-1 text-[10px] font-normal text-slate-400">#{c.customer_id}</span>
                            </td>
                            <td className="p-1 text-[12px] text-slate-800">{cleanOrTransliterateHindi(c.address || '', '')}</td>
                            <td className="print:hidden p-1 text-right font-bold">{c.priority || ''}</td>
                            <td className="print:hidden p-1 text-center whitespace-nowrap">
                              <div className="flex gap-1 justify-center">
                                <button
                                  disabled={remindBusy || !hasMobile(c) || remindedRecently(remindLast[String(c.customer_id)])}
                                  title={!hasMobile(c) ? 'मोबाइल नंबर नहीं है'
                                    : remindedRecently(remindLast[String(c.customer_id)]) ? `पिछले ${REMINDER_GAP_DAYS} दिन में भेजा जा चुका है`
                                    : 'WhatsApp पर रिमाइंडर भेजें'}
                                  onClick={() => setRemindAsk([c])}
                                  className="px-1.5 py-0.5 bg-[#25D366] hover:bg-[#1EBE5A] disabled:opacity-40 text-white font-bold border border-[#128C7E] cursor-pointer text-[10px]"
                                >
                                  {remindedThisMonth(remindLast[String(c.customer_id)]) ? 'दोबारा' : 'रिमाइंडर'}
                                </button>
                                <button
                                  title="इस ग्राहक की पेमेंट रसीद बनाएँ"
                                  onClick={() => setPaidFor(c)}
                                  className="px-1.5 py-0.5 bg-[#0A246A] hover:bg-[#1B3D8F] text-white font-bold border border-black cursor-pointer text-[10px]"
                                >
                                  Paid
                                </button>
                                <button
                                  title={noSend.has(Number(c.customer_id)) ? '"सभी को भेजें" में फिर से शामिल करें' : '"सभी को भेजें" (बिल और रिमाइंडर) में इसे न भेजें — जैसे संस्था'}
                                  onClick={() => toggleNoSend(Number(c.customer_id))}
                                  className={`px-1.5 py-0.5 font-bold border cursor-pointer text-[10px] ${noSend.has(Number(c.customer_id)) ? 'bg-violet-600 text-white border-violet-800' : 'bg-white text-violet-700 border-violet-400'}`}
                                >
                                  {noSend.has(Number(c.customer_id)) ? '↺ चालू करें' : '🚫 रोकें'}
                                </button>
                              </div>
                              {noSend.has(Number(c.customer_id)) && <div className="mt-0.5 text-[10px] font-bold text-violet-700">🚫 सभी को भेजें में नहीं</div>}
                              {!hasMobile(c) ? (
                                <div className="mt-0.5 text-[10px] text-slate-500">मोबाइल नहीं</div>
                              ) : remindLast[String(c.customer_id)] ? (
                                <div
                                  className={`mt-0.5 text-[10px] font-bold ${remindedThisMonth(remindLast[String(c.customer_id)]) ? 'text-[#128C7E]' : 'text-slate-500'}`}
                                  title={new Date(remindLast[String(c.customer_id)]).toLocaleString('en-IN')}
                                >
                                  ✓ भेजा {remindDay(remindLast[String(c.customer_id)])}
                                </div>
                              ) : (
                                <div className="mt-0.5 text-[10px] text-orange-700">अभी नहीं भेजा</div>
                              )}
                            </td>
                          </tr>
                          </React.Fragment>
                          );
                        })}
                        {listRows.length === 0 && (
                          <tr><td colSpan={6} className="p-4 text-center text-slate-600">कोई बकाया नहीं</td></tr>
                        )}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-black font-black text-[14px]">
                          <td className="print:hidden"></td>
                          <td className="p-1 text-right">{total}</td>
                          <td colSpan={2} className="p-1">कुल बकाया ({listRows.length} ग्राहक)</td>
                          <td className="print:hidden"></td>
                          <td className="print:hidden"></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                </div>
                  );
                })()}
                </>
                );
              })()}
              {activeReport === 'due_region_summary' && reportData.view !== 'customers' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Reg ID</th>
                      <th className="p-1 text-left border-r border-black">Region / Area Name</th>
                      <th className="p-1 text-right border-r border-black">Total Cust</th>
                      <th className="p-1 text-right border-r border-black">Due Cust</th>
                      <th className="p-1 text-right border-r border-black">Adv Cust</th>
                      <th className="p-1 text-right border-r border-black">Total Dues (₹)</th>
                      <th className="p-1 text-right border-r border-black">Total Adv (₹)</th>
                      <th className="p-1 text-right font-black">Net Receivable (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.region_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.region_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.region_name}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono">{r.totalCust}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono text-red-800">{r.dueCust}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono text-emerald-800">{r.advCust}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono font-bold text-red-900">
                          ₹{Number(r.totalDue).toFixed(2)}
                        </td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono text-emerald-800">
                          ₹{Number(r.totalAdv).toFixed(2)}
                        </td>
                        <td className="p-1 text-right font-mono font-black text-slate-900">
                          ₹{(Number(r.totalDue) - Number(r.totalAdv)).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                    {reportData.summary && (
                      <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                        <td colSpan={2} className="p-1.5 text-left uppercase border-r border-black">Grand Total:</td>
                        <td className="p-1.5 text-right font-mono border-r border-black">{reportData.summary.total_customers}</td>
                        <td className="p-1.5 text-right font-mono border-r border-black text-red-900">{reportData.summary.due_customers}</td>
                        <td className="p-1.5 text-right font-mono border-r border-black text-emerald-800">{reportData.summary.advance_customers}</td>
                        <td className="p-1.5 text-right font-mono border-r border-black text-red-900">₹{Number(reportData.summary.total_due_amount).toFixed(2)}</td>
                        <td className="p-1.5 text-right font-mono border-r border-black text-emerald-800">₹{Number(reportData.summary.total_advance_amount).toFixed(2)}</td>
                        <td className="p-1.5 text-right font-mono text-sm text-blue-900">₹{Number(reportData.summary.net_outstanding).toFixed(2)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 5: CUSTOMER DETAIL / MONTH REGISTER */}
              {/* ========================================================================= */}
              {activeReport === 'cust_detail_month' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Address</th>
                      <th className="p-1 text-left border-r border-black">Subscribed Newspapers</th>
                      <th className="p-1 text-left border-r border-black">Hawker</th>
                      <th className="p-1 text-right font-black w-24">Balance (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((c: any) => (
                      <tr key={c.customer_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold">#{c.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">
                          <div>{c.name}</div>
                          {c.name_hindi && <div className="text-[10px] text-slate-600 font-sans">{cleanOrTransliterateHindi(c.name_hindi, c.name)}</div>}
                        </td>
                        <td className="p-1 border-r border-slate-300 text-slate-700 truncate max-w-[200px]">{c.address}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-900 font-medium">{c.publications}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{c.hawkers}</td>
                        <td className="p-1 text-right font-mono font-bold text-red-900">
                          ₹{Number(c.due_amount).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* CUSTOMER DETAIL and CUSTOMER MONTHWISE DETAIL: one customer, as in the old software */}
              {/* ========================================================================= */}
              {/* Drawn only from data of the same kind: switching report keeps the old data until the new arrives */}
              {(activeReport === 'cust_detail' || activeReport === 'cust_monthwise') && Array.isArray(reportData?.customers)
                && reportData?.kind === (activeReport === 'cust_detail' ? 'detail' : 'monthwise') && (() => {
                const money = (n: number) => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                const day = (v: string) => {
                  const t = String(v || '').trim();
                  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
                  return iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : t;
                };
                const list: any[] = reportData.customers;
                const HINDI_MONTH: Record<string, string> = {
                  January: 'जनवरी', February: 'फरवरी', March: 'मार्च', April: 'अप्रैल', May: 'मई', June: 'जून',
                  July: 'जुलाई', August: 'अगस्त', September: 'सितम्बर', October: 'अक्टूबर', November: 'नवम्बर', December: 'दिसम्बर'
                };
                const hindiMonth = (m: string) => String(m || '').replace(/^([A-Za-z]+)/, w => HINDI_MONTH[w] || w);
                // Due shows as बकाया, advance as जमा
                const dueOrAdvance = (n: number, f: (v: number) => string = money) => {
                  const v = Number(n) || 0;
                  if (Math.abs(v) < 0.005) return <span>{f(0)}</span>;
                  return v > 0
                    ? <span className="text-red-900">बकाया {f(v)}</span>
                    : <span className="text-emerald-800">जमा {f(-v)}</span>;
                };
                const detailFlow = activeReport === 'cust_detail';
                if (list.length === 0) return <div className="p-8 text-center text-slate-600">इस क्षेत्र में कोई ग्राहक नहीं मिला</div>;
                return (
                <div>
                  {list.length > 1 && (
                    <div className="mb-2 text-[12px] font-bold text-slate-700">
                      {list.length} ग्राहक — {detailFlow ? 'प्रिंट में एक के बाद एक, पेज भरने पर अगला पेज' : 'हर ग्राहक प्रिंट में नए पेज से शुरू होगा'}
                    </div>
                  )}
                  {list.map((x: any, idx: number) => {
                    const c = x.customer;
                    return (
                    <div key={c.customer_id} className={`space-y-2 ${detailFlow ? 'mb-4' : 'mb-6'}`}
                      style={detailFlow ? { breakInside: 'avoid', pageBreakInside: 'avoid' } : idx > 0 ? { breakBefore: 'page', pageBreakBefore: 'always' } : undefined}>
                      <div className="grid grid-cols-[auto_1fr_auto_1fr] gap-x-3 gap-y-0.5 border border-black p-2 text-[12px]">
                        <span className="font-bold">ग्राहक:</span>
                        <span className="font-black">
                          {c.name_hindi ? cleanOrTransliterateHindi(c.name_hindi, c.name) : c.name}
                          {c.name_hindi && <span className="ml-1 text-[10px] font-normal text-slate-600">{c.name}</span>}
                        </span>
                        <span className="font-bold">क्षेत्र:</span>
                        <span>{c.region_name || '-'}</span>
                        <span className="font-bold">पता:</span>
                        <span>{cleanOrTransliterateHindi(c.address || '', '') || '-'}</span>
                        {/* The customer's account no. (Himanshu, 7 Dec 2026), in place of the priority */}
                        <span className="font-bold">खाता नं.:</span>
                        <span className="font-black font-mono">{c.customer_id}</span>
                        <span className="font-bold">फोन:</span>
                        <span className="col-span-3">{c.phone || '-'}</span>
                      </div>

                      {activeReport === 'cust_detail' ? (
                        <>
                        <table className="w-full text-xs border-collapse border border-black">
                          <thead>
                            <tr className="border-b-2 border-black bg-slate-100 font-bold text-[11px]">
                              <th className="p-1 text-center border-r border-black w-14">क्र.सं.</th>
                              <th className="p-1 text-left border-r border-black">पेपर</th>
                              <th className="p-1 text-left border-r border-black">हॉकर</th>
                              <th className="p-1 text-center border-r border-black w-14">संख्या</th>
                              <th className="p-1 text-center border-r border-black w-20">वितरण दिन</th>
                              <th className="p-1 text-center border-r border-black w-24">शुरू दिनांक</th>
                              <th className="p-1 text-center w-24">बंद दिनांक</th>
                            </tr>
                          </thead>
                          <tbody>
                            {x.rows.map((r: any, i: number) => (
                              <tr key={i} className={`border-b border-slate-300 text-[11px] ${r.close_date ? 'text-slate-500' : ''}`}>
                                <td className="p-1 text-center border-r border-slate-300 font-mono">{r.sno ?? i + 1}</td>
                                <td className={`p-1 border-r border-slate-300 font-bold ${r.close_date ? 'line-through' : 'text-blue-950'}`}
                                  style={r.close_date ? { textDecorationColor: '#dc2626', textDecorationThickness: '2px' } : undefined}>{r.item}</td>
                                <td className="p-1 border-r border-slate-300">{r.hawker || '-'}</td>
                                <td className="p-1 text-center border-r border-slate-300 font-mono font-bold">{r.qty}</td>
                                <td className="p-1 text-center border-r border-slate-300 font-mono">{r.del_day}</td>
                                <td className="p-1 text-center border-r border-slate-300 font-mono">{day(r.start_date) || '-'}</td>
                                <td className="p-1 text-center font-mono font-bold text-red-800">{day(r.close_date) || ''}</td>
                              </tr>
                            ))}
                            {x.rows.length === 0 && (
                              <tr><td colSpan={7} className="p-3 text-center text-slate-600">इस ग्राहक के कोई पेपर नहीं हैं</td></tr>
                            )}
                          </tbody>
                        </table>

                        {/* Stops: temporary (from - to) and permanent; left out of a region's list when there are none */}
                        {(x.stops.length > 0 || list.length === 1) && (
                        <table className="w-full text-xs border-collapse border border-black">
                          <thead>
                            <tr className="border-b-2 border-black bg-amber-50 font-bold text-[11px]">
                              <th colSpan={5} className="p-1 text-left">बंद (Discontinue) — अस्थायी / स्थायी</th>
                            </tr>
                            <tr className="border-b border-black bg-slate-100 font-bold text-[11px]">
                              <th className="p-1 text-left border-r border-black">पेपर</th>
                              <th className="p-1 text-center border-r border-black w-24">प्रकार</th>
                              <th className="p-1 text-center border-r border-black w-24">से</th>
                              <th className="p-1 text-center border-r border-black w-24">तक</th>
                              <th className="p-1 text-center w-24">एंट्री दिनांक</th>
                            </tr>
                          </thead>
                          <tbody>
                            {x.stops.map((d: any, i: number) => (
                              <tr key={i} className="border-b border-slate-300 text-[11px]">
                                <td className="p-1 border-r border-slate-300 font-bold">{d.item}</td>
                                <td className={`p-1 text-center border-r border-slate-300 font-bold ${d.type === 'Temporary' ? 'text-amber-800' : 'text-red-800'}`}>{d.type === 'Temporary' ? 'अस्थायी' : 'स्थायी'}</td>
                                <td className="p-1 text-center border-r border-slate-300 font-mono">{day(d.from) || '-'}</td>
                                <td className="p-1 text-center border-r border-slate-300 font-mono">{day(d.to) || '-'}</td>
                                <td className="p-1 text-center font-mono">{day(d.entry) || '-'}</td>
                              </tr>
                            ))}
                            {x.stops.length === 0 && (
                              <tr><td colSpan={5} className="p-2 text-center text-slate-600">कोई बंद (Discontinue) नहीं</td></tr>
                            )}
                          </tbody>
                        </table>
                        )}
                        </>
                      ) : (() => {
                        // One column per paper; Delivery, Discount and Less only when the year has any
                        const papers: string[] = x.paper_names || [];
                        // More than 6 papers: their short names (TOI, RP...) so the table fits the page
                        const useShort = papers.length > 6;
                        const heading = (name: string, i: number) => (useShort ? (x.paper_short?.[i] || name) : name);
                        // A wide table is made compact so it fits the page: whole rupees without .00,
                        // short dates (15/10/26), smaller text and padding
                        const amt = (n: number) => {
                          const v = Number(n) || 0;
                          if (!useShort) return money(v);
                          return Number.isInteger(v) ? v.toLocaleString('en-IN') : money(v);
                        };
                        const shortDay = (v: string) => (useShort ? day(v).replace(/\/(\d{2})(\d{2})$/, '/$2') : day(v));
                        const fs = useShort ? 'text-[10px]' : 'text-[11px]';
                        const pad = useShort ? 'px-0.5 py-1' : 'p-1';
                        const t = x.totals;
                        const cols = [
                          { key: 'delivery', label: 'डिलीवरी', show: !!t.delivery },
                          { key: 'discount', label: 'छूट', show: !!t.discount },
                          { key: 'total', label: 'कुल', show: true, bold: true }
                        ].filter(col => col.show);
                        const lessShown = !!t.less;
                        const span = 1 + papers.length + cols.length;
                        const payCols = 3 + (lessShown ? 1 : 0);
                        return (
                        <>
                        <table className="w-full text-xs border-collapse border border-black">
                          <thead>
                            <tr className={`border-b-2 border-black bg-slate-100 font-bold ${fs}`}>
                              <th className={`${pad} text-left border-r border-black`}>माह</th>
                              {papers.map((name, i) => (
                                <th key={name} title={name} className={`${pad} text-right border-r border-black leading-tight`}>{heading(name, i)}</th>
                              ))}
                              {cols.map(col => (
                                <th key={col.key} className={`${pad} text-right border-r border-black`}>{col.label}</th>
                              ))}
                              <th className={`${pad} text-right border-r border-black`}>प्राप्त राशि</th>
                              <th className={`${pad} text-center border-r border-black`}>प्राप्ति दिनांक</th>
                              <th className={`${pad} text-center border-r border-black`}>रसीद नं.</th>
                              {lessShown && <th className={`${pad} text-right border-r border-black`}>कटौती</th>}
                              <th className={`${pad} text-right`}>बकाया / जमा</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr className={`border-b border-slate-400 ${fs} bg-amber-50`}>
                              {/* Brought forward on 1 April: counted in the कुल column, so the total includes it */}
                              <td colSpan={span - 1} className={`${pad} border-r border-slate-300 font-bold`}>पिछला बकाया (1 अप्रैल {selectedYear})</td>
                              <td className={`${pad} text-right border-r border-slate-300 font-mono font-bold whitespace-nowrap`}>
                                {Number(x.opening) < 0 ? <span className="text-emerald-800">जमा {amt(-x.opening)}</span> : amt(x.opening)}
                              </td>
                              <td colSpan={payCols} className={`${pad} border-r border-slate-300`}></td>
                              <td className="p-1"></td>
                            </tr>
                            {x.rows.map((r: any) => {
                              // Each payment on its own line inside the month: amount, date, receipt no.
                              const pays: any[] = r.payments || [];
                              const stack = (f: (p: any) => React.ReactNode) => pays.length
                                ? pays.map((p: any, i: number) => <div key={i}>{f(p)}</div>) : null;
                              return (
                              <tr key={r.month} className={`border-b border-slate-300 ${fs} align-top`}>
                                <td className={`${pad} border-r border-slate-300 font-bold whitespace-nowrap`}>{hindiMonth(r.month)}</td>
                                {papers.map(name => {
                                  const paperAmount = r.papers.find((p: any) => p.name === name)?.amount;
                                  return <td key={name} className={`${pad} text-right border-r border-slate-300 font-mono`}>{paperAmount ? amt(paperAmount) : ''}</td>;
                                })}
                                {cols.map(col => (
                                  <td key={col.key} className={`${pad} text-right border-r border-slate-300 font-mono ${col.bold ? 'font-bold' : ''}`}>
                                    {r[col.key] ? amt(r[col.key]) : ''}
                                  </td>
                                ))}
                                <td className={`${pad} text-right border-r border-slate-300 font-mono text-emerald-800`}>{stack(p => amt(p.amount))}</td>
                                <td className={`${pad} text-center border-r border-slate-300 font-mono whitespace-nowrap`}>{stack(p => shortDay(p.date) || '-')}</td>
                                <td className={`${pad} text-center border-r border-slate-300 font-mono`}>{stack(p => p.receipt_no || '-')}</td>
                                {lessShown && <td className={`${pad} text-right border-r border-slate-300 font-mono`}>{stack(p => (p.less ? amt(p.less) : ''))}</td>}
                                <td className={`${pad} text-right font-mono font-black whitespace-nowrap`}>{dueOrAdvance(r.balance, amt)}</td>
                              </tr>
                              );
                            })}
                            {x.rows.length === 0 && (
                              <tr><td colSpan={span + payCols + 1} className="p-3 text-center text-slate-600">इस साल का कोई बिल या भुगतान नहीं</td></tr>
                            )}
                            <tr className={`border-t-2 border-black font-black ${fs} bg-slate-100`}>
                              <td className={`${pad} border-r border-black`}>कुल</td>
                              {papers.map((name, i) => (
                                <td key={name} className={`${pad} text-right border-r border-black font-mono`}>{amt(x.paper_totals?.[i])}</td>
                              ))}
                              {cols.map(col => (
                                <td key={col.key} className={`${pad} text-right border-r border-black font-mono`}>
                                  {/* The total includes the balance brought forward on 1 April */}
                                  {amt(col.key === 'total' ? Number(t.total) + Number(x.opening || 0) : t[col.key])}
                                </td>
                              ))}
                              <td className={`${pad} text-right border-r border-black font-mono`}>{amt(t.received)}</td>
                              <td className={`${pad} border-r border-black`}></td>
                              <td className={`${pad} border-r border-black`}></td>
                              {lessShown && <td className={`${pad} text-right border-r border-black font-mono`}>{amt(t.less)}</td>}
                              <td className={`${pad} text-right font-mono whitespace-nowrap`}>{dueOrAdvance(t.balance, amt)}</td>
                            </tr>
                          </tbody>
                        </table>
                        {useShort && (
                          <div className="text-[10px] text-slate-700 leading-snug">
                            <b>संक्षिप्त नाम:</b>{' '}
                            {papers.map((name, i) => heading(name, i) !== name ? `${heading(name, i)} = ${name}` : null).filter(Boolean).join(' · ')}
                          </div>
                        )}
                        </>
                        );
                      })()}
                    </div>
                    );
                  })}
                </div>
                );
              })()}

              {/* ========================================================================= */}
              {/* REPORT 6: RETAIL SALE REGION DATE WISE REPORT */}
              {/* ========================================================================= */}
              {activeReport === 'retailsale_region_datewise' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Region</th>
                      <th className="p-1 text-left border-r border-black">Newspaper Subscriptions</th>
                      <th className="p-1 text-center border-r border-black w-16">Copies</th>
                      <th className="p-1 text-right border-r border-black w-24">Monthly Est (₹)</th>
                      <th className="p-1 text-right font-black w-24">Due Amt (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.customer_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold">#{r.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">
                          <div>{r.name}</div>
                          {r.name_hindi && <div className="text-[10px] text-slate-600 font-sans">{cleanOrTransliterateHindi(r.name_hindi, r.name)}</div>}
                        </td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{r.region_name}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-900">{r.publications}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono font-bold">{r.copies}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono font-bold text-emerald-900">₹{Number(r.estimated_amount).toFixed(2)}</td>
                        <td className="p-1 text-right font-mono font-bold text-red-900">₹{Number(r.due_amount).toFixed(2)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={5} className="p-1.5 text-left uppercase border-r border-black">Total Estimated Monthly Revenue:</td>
                      <td className="p-1.5 text-right font-mono text-sm text-emerald-900 border-r border-black">₹{Number(reportData.total_estimated || 0).toFixed(2)}</td>
                      <td className="p-1.5 text-right font-mono">---</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 7: COLLECTION AGENT DUES REPORT */}
              {/* ========================================================================= */}
              {activeReport === 'collection_agent_dues' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1.5 text-center border-r border-black w-14">Agent ID</th>
                      <th className="p-1.5 text-left border-r border-black">Collection Agent Name</th>
                      <th className="p-1.5 text-left border-r border-black">Address</th>
                      <th className="p-1.5 text-right border-r border-black w-24">Customers</th>
                      <th className="p-1.5 text-right border-r border-black w-24">Due Cust</th>
                      <th className="p-1.5 text-right border-r border-black w-28">Total Dues (₹)</th>
                      <th className="p-1.5 text-right font-black w-28">Net Collectible (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((a: any) => (
                      <tr key={a.agent_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1.5 text-center border-r border-slate-300 font-mono font-bold">#{a.agent_id}</td>
                        <td className="p-1.5 border-r border-slate-300 font-bold text-blue-950">{a.agent_name}</td>
                        <td className="p-1.5 border-r border-slate-300 text-slate-700">{a.address}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono">{a.total_customers}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono text-red-800">{a.due_customers}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold text-red-900">₹{Number(a.total_due).toFixed(2)}</td>
                        <td className="p-1.5 text-right font-mono font-black text-blue-900">₹{Number(a.net_collectible).toFixed(2)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={5} className="p-1.5 text-left uppercase border-r border-black">Grand Total:</td>
                      <td className="p-1.5 text-right font-mono text-red-900 border-r border-black">₹{Number(reportData.total_due || 0).toFixed(2)}</td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">₹{Number(reportData.net_total || 0).toFixed(2)}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 8: REGION WISE PUBLICATION DAILY DISTRIBUTION MATRIX */}
              {/* ========================================================================= */}
              {activeReport === 'region_pub_daily' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-12">Reg ID</th>
                      <th className="p-1 text-left border-r border-black">Delivery Region Name</th>
                      {(reportData.target_pubs || []).map((tp: any) => (
                        <th key={tp.publica_id} className="p-1 text-right border-r border-black">
                          {tp.name}
                        </th>
                      ))}
                      <th className="p-1 text-right font-black w-24">Total Copies</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.region.region_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.region.region_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.region.region_name}</td>
                        {(reportData.target_pubs || []).map((tp: any) => (
                          <td key={tp.publica_id} className="p-1 border-r border-slate-300 text-right font-mono">
                            {r.counts[tp.publica_id] || '-'}
                          </td>
                        ))}
                        <td className="p-1 text-right font-mono font-black text-slate-900 bg-slate-50">
                          {r.total}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={2} className="p-1.5 text-left uppercase border-r border-black">Total Distribution:</td>
                      {(reportData.target_pubs || []).map((tp: any) => (
                        <td key={tp.publica_id} className="p-1.5 text-right font-mono border-r border-black">
                          {reportData.pub_totals?.[tp.publica_id] || 0}
                        </td>
                      ))}
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">{reportData.grand_total}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 9: REGION-WISE START END REPORT */}
              {/* ========================================================================= */}
              {activeReport === 'region_start_end' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1.5 text-center border-r border-black w-14">Reg ID</th>
                      <th className="p-1.5 text-left border-r border-black">Region Name</th>
                      <th className="p-1.5 text-right border-r border-black w-28">New Subscriptions Started</th>
                      <th className="p-1.5 text-right border-r border-black w-28">Discontinued / Closed</th>
                      <th className="p-1.5 text-right font-black w-28">Net Circulation Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.region_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1.5 text-center border-r border-slate-300 font-mono font-bold">#{r.region_id}</td>
                        <td className="p-1.5 border-r border-slate-300 font-bold text-blue-950">{r.region_name}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold text-emerald-800">+{r.started}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold text-red-800">-{r.ended}</td>
                        <td className="p-1.5 text-right font-mono font-black text-blue-900">
                          {r.net_change >= 0 ? `+${r.net_change}` : `${r.net_change}`}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={2} className="p-1.5 text-left uppercase border-r border-black">Total Net Change:</td>
                      <td className="p-1.5 text-right font-mono text-emerald-900 border-r border-black">+{reportData.total_started}</td>
                      <td className="p-1.5 text-right font-mono text-red-900 border-r border-black">-{reportData.total_ended}</td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">
                        {reportData.total_started - reportData.total_ended >= 0 
                          ? `+${reportData.total_started - reportData.total_ended}` 
                          : `${reportData.total_started - reportData.total_ended}`}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 10: CUSTOMER PUBLICATION STARTING */}
              {/* ========================================================================= */}
              {activeReport === 'cust_pub_starting' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Publication</th>
                      <th className="p-1 text-center border-r border-black w-24">Start Date</th>
                      <th className="p-1 text-center border-r border-black w-14">Qty</th>
                      <th className="p-1 text-left border-r border-black">Hawker</th>
                      <th className="p-1 text-left">Circulation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.customer_name}</td>
                        <td className="p-1 border-r border-slate-300 font-bold">{r.publication}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono">{r.start_date}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono font-bold">{r.qty}</td>
                        <td className="p-1 border-r border-slate-300">{r.hawker}</td>
                        <td className="p-1 text-slate-600">{r.circulation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 11: CIRCULATION TYPE PUBLICATION REPORT */}
              {/* ========================================================================= */}
              {activeReport === 'circ_type_pub' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-2 text-left border-r border-black">Circulation Shift</th>
                      <th className="p-2 text-right border-r border-black">Total Subscriptions</th>
                      <th className="p-2 text-right border-r border-black">Total Daily Copies</th>
                      <th className="p-2 text-left">Major Publications Distributed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-2 border-r border-slate-300 font-bold text-blue-950">{r.circulation}</td>
                        <td className="p-2 border-r border-slate-300 text-right font-mono font-bold">{r.total_subscriptions}</td>
                        <td className="p-2 border-r border-slate-300 text-right font-mono font-black text-blue-900">{r.total_copies}</td>
                        <td className="p-2 text-slate-800 text-[11px]">{r.top_publications}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 12: CUSTOMER CHOOSE PUBLICATION */}
              {/* ========================================================================= */}
              {activeReport === 'cust_choose_pub' && (
                <div>
                  <div className="bg-blue-50 p-2 border border-blue-200 mb-2 font-sans font-bold flex justify-between">
                    <span>Subscribers for: {reportData.selected_pub}</span>
                    <span>Total Copies: {reportData.total_copies}</span>
                  </div>
                  <table className="w-full text-xs border-collapse border border-black">
                    <thead>
                      <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                        <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                        <th className="p-1 text-left border-r border-black">Customer Name</th>
                        <th className="p-1 text-left border-r border-black">Address</th>
                        <th className="p-1 text-left border-r border-black">Region</th>
                        <th className="p-1 text-left border-r border-black">Hawker</th>
                        <th className="p-1 text-center border-r border-black w-14">Qty</th>
                        <th className="p-1 text-center w-24">Since</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.rows.map((r: any, idx: number) => (
                        <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                          <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.customer_id}</td>
                          <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.name}</td>
                          <td className="p-1 border-r border-slate-300 text-slate-700">{r.address}</td>
                          <td className="p-1 border-r border-slate-300 text-slate-600">{r.region_name}</td>
                          <td className="p-1 border-r border-slate-300">{r.hawker_name}</td>
                          <td className="p-1 border-r border-slate-300 text-center font-mono font-bold">{r.qty}</td>
                          <td className="p-1 text-center font-mono">{r.start_date}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* ========================================================================= */}
              {/* REPORT 13: DISCONTINUE REPORTS */}
              {/* ========================================================================= */}
              {(activeReport === 'discontinue_datewise' || activeReport === 'discontinue_hawkerwise') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Address</th>
                      <th className="p-1 text-left border-r border-black">Publication Stopped</th>
                      <th className="p-1 text-center border-r border-black w-24">From Date</th>
                      <th className="p-1 text-center border-r border-black w-24">To Date</th>
                      <th className="p-1 text-center w-24">Hold Type</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((d: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{d.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{d.customer_name}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{d.address}</td>
                        <td className="p-1 border-r border-slate-300 font-bold">{d.publication}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono">{d.from_date || '---'}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono">{d.to_date || 'Permanent'}</td>
                        <td className="p-1 text-center font-bold text-rose-800">{d.type}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 14: RECEIPT NUMBER WISE & ACTUAL AMOUNT */}
              {/* ========================================================================= */}
              {(activeReport === 'receipt_nowise' || activeReport === 'receipt_realamt') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-20">Receipt No</th>
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-center border-r border-black w-24">Receipt Date</th>
                      <th className="p-1 text-right border-r border-black w-20">Due Amt</th>
                      <th className="p-1 text-right border-r border-black w-24">Received (₹)</th>
                      <th className="p-1 text-right border-r border-black w-16">Less Amt</th>
                      <th className="p-1 text-right border-r border-black w-20">Balance</th>
                      <th className="p-1 text-center w-16">Mode</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.receipt_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold text-blue-900">{r.receipt_no}</td>
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.customer_name}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono">{r.bill_date}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono">₹{Number(r.due_amt).toFixed(2)}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono font-bold text-emerald-800">₹{Number(r.received_amt).toFixed(2)}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono">₹{Number(r.less_amt).toFixed(2)}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono">₹{Number(r.balance).toFixed(2)}</td>
                        <td className="p-1 text-center font-bold">{r.payment_mode}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={5} className="p-1.5 text-left uppercase border-r border-black">Total Receipts Collected:</td>
                      <td className="p-1.5 text-right font-mono text-sm text-emerald-900 border-r border-black">₹{Number(reportData.total_received || 0).toFixed(2)}</td>
                      <td className="p-1.5 text-right font-mono border-r border-black">₹{Number(reportData.total_discount || 0).toFixed(2)}</td>
                      <td colSpan={2}></td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 15: PURCHASE DATE WISE & PUBLISHER WISE */}
              {/* ========================================================================= */}
              {(activeReport === 'purchase_datewise' || activeReport === 'purchase_publisherwise') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1.5 text-left border-r border-black">{activeReport === 'purchase_datewise' ? 'Date — Publisher' : 'Publisher / Press Name'}</th>
                      <th className="p-1.5 text-left border-r border-black">Contact Person / Phone</th>
                      <th className="p-1.5 text-left border-r border-black">Station / City</th>
                      <th className="p-1.5 text-right border-r border-black w-28">Copies</th>
                      <th className="p-1.5 text-right font-black w-36">Purchase Amount (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((p: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1.5 border-r border-slate-300 font-bold text-blue-950">{p.name}</td>
                        <td className="p-1.5 border-r border-slate-300 text-slate-700">{p.contact}</td>
                        <td className="p-1.5 border-r border-slate-300">{p.city}</td>
                        <td className="p-1.5 border-r border-slate-300 text-right font-mono font-bold">{p.totalCopies}</td>
                        <td className="p-1.5 text-right font-mono font-black text-emerald-900">₹{Number(p.totalAmount).toFixed(2)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={3} className="p-1.5 text-left uppercase border-r border-black">Total Newspaper Procurement:</td>
                      <td className="p-1.5 text-right font-mono border-r border-black">{reportData.total_copies}</td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">₹{Number(reportData.total_amount || 0).toFixed(2)}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 16: COUNTER SALE REPORTS */}
              {/* ========================================================================= */}
              {(activeReport === 'countersale_datewise' || activeReport === 'countersale_pubwise') && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Txn ID</th>
                      <th className="p-1 text-center border-r border-black w-24">Date</th>
                      <th className="p-1 text-left border-r border-black">Publication Name</th>
                      <th className="p-1 text-left border-r border-black">Customer / Counter</th>
                      <th className="p-1 text-center border-r border-black w-14">Qty</th>
                      <th className="p-1 text-right border-r border-black w-20">Rate (₹)</th>
                      <th className="p-1 text-right font-black w-24">Total (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((s: any) => (
                      <tr key={s.id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{s.id}</td>
                        <td className="p-1 text-center border-r border-slate-300 font-mono">{s.sale_date}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{s.publication}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{s.customer_name}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-mono font-bold">{s.qty}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono">₹{Number(s.rate).toFixed(2)}</td>
                        <td className="p-1 text-right font-mono font-bold text-emerald-800">₹{Number(s.total_amt).toFixed(2)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={6} className="p-1.5 text-left uppercase border-r border-black">Grand Total Cash Sales:</td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">₹{Number(reportData.total_amount || 0).toFixed(2)}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 17: HAWKER CUSTOMER PRIORITY REPORT */}
              {/* ========================================================================= */}
              {activeReport === 'hawker_cust_priority' && (
                <table className="w-full text-xs border-collapse border border-black">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1 text-center border-r border-black w-14">Priority</th>
                      <th className="p-1 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1 text-left border-r border-black">Customer Name</th>
                      <th className="p-1 text-left border-r border-black">Delivery Address</th>
                      <th className="p-1 text-left">Newspaper & Magazines</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any) => (
                      <tr key={r.customer_id} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-black text-blue-900">#{r.priority}</td>
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.name}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{r.address}</td>
                        <td className="p-1 font-medium">{r.publications}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 18: STICKER PRINTING LABELS */}
              {/* ========================================================================= */}
              {activeReport === 'sticker_printing' && (
                <div className="grid grid-cols-3 gap-3 font-sans">
                  {reportData.rows.map((s: any) => (
                    <div key={s.customer_id} className="border border-slate-400 p-2.5 rounded-xs bg-slate-50 text-[10px] space-y-0.5">
                      <div className="flex justify-between font-bold border-b border-slate-300 pb-0.5">
                        <span className="text-blue-900 font-mono">#{s.customer_id}</span>
                        <span className="text-slate-600">{s.region}</span>
                      </div>
                      <div className="font-bold text-slate-900 text-[11px] pt-0.5">{s.name}</div>
                      <div className="text-slate-600 truncate">{s.address1 || s.address2 || 'Beawar'}</div>
                      <div className="text-[9px] text-slate-500 font-mono">Ph: {s.phone || '---'}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* ========================================================================= */}
              {/* REPORT 19: CONSOLIDATED & DAILY SALE REPORT */}
              {/* ========================================================================= */}
              {(activeReport === 'consolidated_sale' || activeReport === 'daily_sale') && (
                <div className="space-y-4">
                  <table className="w-full text-xs border-collapse border border-black">
                    <thead>
                      <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                        <th className="p-2 text-left border-r border-black">Distribution & Revenue Category</th>
                        <th className="p-2 text-right border-r border-black w-36">Total Amount (₹)</th>
                        <th className="p-2 text-center w-24">Contribution %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.rows.map((r: any, idx: number) => (
                        <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                          <td className="p-2 border-r border-slate-300 font-bold text-blue-950">{r.category}</td>
                          <td className="p-2 border-r border-slate-300 text-right font-mono font-bold text-emerald-900">
                            ₹{Number(r.amount).toFixed(2)}
                          </td>
                          <td className="p-2 text-center font-mono font-bold">{r.percentage}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                        <td className="p-2 text-left uppercase border-r border-black">Gross Consolidated Revenue:</td>
                        <td className="p-2 text-right font-mono text-sm text-blue-900 border-r border-black">
                          ₹{Number(reportData.grand_total || 0).toFixed(2)}
                        </td>
                        <td className="p-2 text-center font-mono">100.0%</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              {/* ========================================================================= */}
              {/* REPORT 20: COLLECTION DATEWISE & HAWKER DATEWISE */}
              {/* ========================================================================= */}
              {(activeReport === 'collection_datewise' || activeReport === 'collection_hawker_datewise') && (
                <table className="w-full text-xs border-collapse border border-black font-sans">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1.5 text-center border-r border-black w-24">Receipt No</th>
                      <th className="p-1.5 text-center border-r border-black w-24">Date</th>
                      <th className="p-1.5 text-center border-r border-black w-14">Cust ID</th>
                      <th className="p-1.5 text-left border-r border-black">Customer Name</th>
                      <th className="p-1.5 text-left border-r border-black">Region</th>
                      <th className="p-1.5 text-center border-r border-black w-20">Mode</th>
                      <th className="p-1.5 text-right font-black w-28">Collected Amount (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold text-blue-900">{r.receipt_no}</td>
                        <td className="p-1 text-center border-r border-slate-300 font-mono">{r.receipt_date}</td>
                        <td className="p-1 text-center border-r border-slate-300 font-mono">#{r.customer_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.customer_name}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{r.region_name}</td>
                        <td className="p-1 border-r border-slate-300 text-center font-bold">{r.mode}</td>
                        <td className="p-1 text-right font-mono font-bold text-emerald-800">₹{Number(r.amount).toFixed(2)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={6} className="p-1.5 text-left uppercase border-r border-black">Total Collections:</td>
                      <td className="p-1.5 text-right font-mono text-sm text-emerald-900">₹{Number(reportData.total_amount || 0).toFixed(2)}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* ========================================================================= */}
              {/* REPORT 21: HAWKER REPORT DATEWISE */}
              {/* ========================================================================= */}
              {activeReport === 'hawker_report_datewise' && (
                <table className="w-full text-xs border-collapse border border-black font-sans">
                  <thead>
                    <tr className="border-b-2 border-t border-black bg-slate-100 font-bold text-[11px]">
                      <th className="p-1.5 text-center border-r border-black w-14">Hawker ID</th>
                      <th className="p-1.5 text-left border-r border-black">Hawker / Distributor Name</th>
                      <th className="p-1.5 text-left border-r border-black">Delivery Area / Region</th>
                      <th className="p-1.5 text-right border-r border-black w-28">Active Customers</th>
                      <th className="p-1.5 text-right font-black w-28">Daily Copies Delivered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.rows.map((r: any, idx: number) => (
                      <tr key={idx} className="border-b border-slate-300 text-[11px] hover:bg-yellow-50">
                        <td className="p-1 text-center border-r border-slate-300 font-mono font-bold">#{r.hawker_id}</td>
                        <td className="p-1 border-r border-slate-300 font-bold text-blue-950">{r.hawker_name}</td>
                        <td className="p-1 border-r border-slate-300 text-slate-700">{r.area}</td>
                        <td className="p-1 border-r border-slate-300 text-right font-mono font-bold">{r.active_customers}</td>
                        <td className="p-1 text-right font-mono font-black text-blue-900">{r.total_copies}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-b-2 border-black font-black text-xs bg-slate-100">
                      <td colSpan={4} className="p-1.5 text-left uppercase border-r border-black">Total Distribution:</td>
                      <td className="p-1.5 text-right font-mono text-sm text-blue-900">{reportData.total_copies}</td>
                    </tr>
                  </tbody>
                </table>
              )}

            </div>
          )}

        </div>

      </div>

      {/* Reminder: what will be sent, asked once before sending */}
      {remindAsk && (() => {
        const withMobile = remindAsk.filter(hasMobile);
        // Reminded in the last few days: the server will not send to them, so they are not offered
        const blocked = withMobile.filter(c => remindedRecently(remindLast[String(c.customer_id)]));
        const open = withMobile.filter(c => !remindedRecently(remindLast[String(c.customer_id)]));
        const sentBefore = open.filter(c => remindedThisMonth(remindLast[String(c.customer_id)]));
        const notYet = open.filter(c => !remindedThisMonth(remindLast[String(c.customer_id)]));
        const first = open[0] || remindAsk[0];
        const leaveName = leaveOut ? (HINDI_MONTH[leaveOut] || leaveOut) : '';
        return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 print:hidden">
          <div className="bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl w-[460px] max-w-[95vw] text-xs">
            <div className="bg-gradient-to-r from-[#075E54] to-[#25D366] text-white px-2 py-1 font-bold">WhatsApp भुगतान रिमाइंडर</div>
            <div className="p-3 space-y-2">
              <div>
                <b>{remindAsk.length}</b> ग्राहक, रिपोर्ट में कुल बकाया <b>₹{reminderAmount(remindAsk.reduce((sum, c) => sum + Number(c.final_balance || 0), 0))}</b>.
                {' '}मोबाइल नंबर वाले: <b>{withMobile.length}</b>{withMobile.length < remindAsk.length ? ' (बाकी छोड़ दिए जाएँगे)' : ''}।
                {leaveName && <> रकम में <b>{leaveName}</b> का बिल नहीं जोड़ा जाएगा।</>}
                {' '}₹{minDue} या कम बकाया वालों को नहीं भेजा जाएगा।
              </div>
              <div className="p-2 bg-[#FFF8DC] border border-[#E0C060] text-[#5C4400]">
                आखिरी रसीद: <b>{remindOpts?.last_receipt ? shortDate(remindOpts.last_receipt.date) : '-'}</b>
                {' '}· आखिरी रिस्टोर: <b>{remindOpts?.restored ? new Date(remindOpts.restored.at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '-'}</b>.
                {' '}अगर इसके बाद पुराने सॉफ्टवेयर में रसीदें डाली गई हैं, तो पहले उन्हें यहाँ लाएँ, वरना पैसे दे चुके ग्राहकों को भी रिमाइंडर जाएगा।
              </div>
              {blocked.length > 0 && (
                <div className="p-2 bg-[#FDECEC] border border-[#E0A0A0] text-[#7A1F1F]">
                  ⛔ <b>{blocked.length}</b> ग्राहकों को पिछले {REMINDER_GAP_DAYS} दिन में रिमाइंडर भेजा जा चुका है ({blocked.slice(0, 5).map(c => `#${c.customer_id} ${remindDay(remindLast[String(c.customer_id)])}`).join(', ')}{blocked.length > 5 ? ' ...' : ''})। उन्हें अभी नहीं भेजा जाएगा।
                </div>
              )}
              {sentBefore.length > 0 && (
                <div className="p-2 bg-[#FFF4CE] border border-[#E0B400] text-[#5C4400]">
                  {sentBefore.length === 1 && open.length === 1 ? (
                    <>⚠ इस ग्राहक को <b>{remindDay(remindLast[String(sentBefore[0].customer_id)])}</b> को इस महीने रिमाइंडर भेजा जा चुका है। क्या दोबारा भेजना है?</>
                  ) : (
                    <>⚠ <b>{sentBefore.length}</b> ग्राहकों को इस महीने रिमाइंडर भेजा जा चुका है ({sentBefore.slice(0, 5).map(c => `#${c.customer_id} ${remindDay(remindLast[String(c.customer_id)])}`).join(', ')}{sentBefore.length > 5 ? ' ...' : ''})। उन्हें दोबारा भेजना है?</>
                  )}
                </div>
              )}
              {open.length > 0 && (
                <>
                  <div className="font-bold">ग्राहक को ऐसा संदेश जाएगा (रिमाइंडर बिल के साथ):</div>
                  <div className="bg-[#DCF8C6] border border-[#B2D8A0] rounded p-2 whitespace-pre-line text-[12px] leading-snug text-black max-h-[50vh] overflow-y-auto">
                    <img
                      src={`/api/whatsapp/reminder?customer_id=${first.customer_id}${leaveOut ? `&leave_out=${leaveOut}` : ''}`}
                      alt="रिमाइंडर बिल"
                      className="w-[220px] mx-auto mb-2 border border-[#B2D8A0] bg-white"
                    />
                    {reminderText(
                      first.name_hindi ? cleanOrTransliterateHindi(first.name_hindi, first.name) : first.name,
                      first.customer_id,
                      Number(first.final_balance)
                    )}
                    {leaveName && <div className="mt-1 text-[11px] text-slate-600">(संदेश में रकम ऊपर बिल वाला "कुल बकाया" होगी, {leaveName} के बिल के बिना)</div>}
                  </div>
                </>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setRemindAsk(null)} className="px-3 py-1 bg-[#ECE9D8] border border-[#404040] cursor-pointer">रद्द करें</button>
                {sentBefore.length > 0 && notYet.length > 0 && (
                  <button
                    onClick={() => sendReminders(notYet)}
                    className="px-3 py-1 bg-white hover:bg-green-50 text-[#075E54] font-bold border border-[#128C7E] cursor-pointer"
                  >
                    सिर्फ़ बाकी {notYet.length} को भेजें
                  </button>
                )}
                <button
                  disabled={open.length === 0}
                  onClick={() => sendReminders(open)}
                  className="px-3 py-1 bg-[#25D366] hover:bg-[#1EBE5A] disabled:opacity-50 text-white font-bold border border-[#128C7E] cursor-pointer"
                >
                  {sentBefore.length === 0 ? `भेजें (${open.length})` : notYet.length > 0 ? `सभी ${open.length} को भेजें (दोबारा भी)` : 'हाँ, दोबारा भेजें'}
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Paid: the receipt entry for this one customer; the due list is worked out again after it */}
      {paidFor && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-2 print:hidden">
          <ReceiptForm
            initialCustomerId={Number(paidFor.customer_id)}
            onClose={() => { setPaidFor(null); fetchReport(); }}
          />
        </div>
      )}
    </div>
  );
}
