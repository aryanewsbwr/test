'use client';

import { fyStartYear } from '@/lib/financialYear';
import React, { useState, useEffect, useRef } from 'react';
import { printSheet } from '@/lib/printSheet';
import { Printer, RefreshCw, X, Search, FileText, Eye, CheckCircle2, ChevronLeft, ChevronRight, Play, Database, Check } from 'lucide-react';
import { Customer, Publication, Rate, Holiday, Discontinue } from '@/lib/types';
import { BillingLineItem, billRoundOff, formatRoundOff } from '@/lib/billingEngine';

interface BillingFormProps {
  onClose: () => void;
  customers?: Customer[];
  publications?: Publication[];
  rates?: Rate[];
  holidays?: Holiday[];
  discontinues?: Discontinue[];
  periodMonth: string;
  periodStartYear: number;
  // Opens Bill Printing (Region Wise), which prints the bills properly on A4
  onPrintBills?: (p: { report: 'bill_print_region' | 'bill_print_single'; region?: string; customerId?: number; customerName?: string; month: string; startYear: number }) => void;
}

const MONTHS = [
  'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December', 'January', 'February', 'March'
];

const latestFyStart = fyStartYear();
const FINANCIAL_YEARS = [0, 1, 2].map(back => {
  const year = latestFyStart - back;
  return { label: `${year}-${year + 1}`, value: `${year}${year + 1}`, year };
});

// The server can answer with a page instead of JSON (time limit, crash), which must still read clearly
async function readBillReply(res: Response) {
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch {}
  if (res.ok && data && !data.error) return data;
  if (data?.error) throw new Error(data.error);
  if (res.status === 504 || /TIMEOUT|timed out/i.test(text)) throw new Error('TIMEOUT');
  if (res.status === 401 || res.status === 403) throw new Error('You are logged out or do not have billing permission. Log in again and run it again.');
  throw new Error(`The server had a problem (code ${res.status}).`);
}

function billErrorText(err: any, month: string): string {
  const msg = String(err?.message || err || '');
  if (msg === 'TIMEOUT') {
    return `The bill run took too long and the server stopped it before it finished. Some ${month} bills may be missing. Run it again (it remakes every bill, nothing is charged twice), or run region by region.`;
  }
  if (/failed to fetch|network|load failed/i.test(msg)) {
    return `The internet connection broke during the bill run. Check the internet and run it again; it remakes every bill, nothing is charged twice.`;
  }
  return msg || 'Bill generation failed.';
}

export default function BillingForm({ onClose, periodMonth, periodStartYear, onPrintBills }: BillingFormProps) {
  // The bill slip alone goes to the printer, not the whole screen behind it
  const slipRef = useRef<HTMLDivElement>(null);
  const periodFinancialYear = `${periodStartYear}${periodStartYear + 1}`;
  const [month, setMonth] = useState(periodMonth);
  const [selectedYear, setSelectedYear] = useState(periodFinancialYear);
  const [selectedRegion, setSelectedRegion] = useState('all');

  // Bill one customer instead of a region
  const [singleMode, setSingleMode] = useState(false);
  const [custQuery, setCustQuery] = useState('');
  const [custSuggestions, setCustSuggestions] = useState<any[]>([]);
  const [selectedCust, setSelectedCust] = useState<any | null>(null);
  const [highlightedCust, setHighlightedCust] = useState(0);

  // Follow the app's Period, including when it is changed while this form is open
  useEffect(() => {
    setMonth(periodMonth);
    setSelectedYear(periodFinancialYear);
  }, [periodMonth, periodFinancialYear]);

  const [commitToDatabase, setCommitToDatabase] = useState(true);
  const [regions, setRegions] = useState<any[]>([]);
  // All Regions: the regions left out of the run (these start unticked)
  const [skippedRegions, setSkippedRegions] = useState<Set<number>>(new Set());
  const regionIdOf = (r: any) => Number(r.region_id || r.id);
  const pickedRegionIds = regions.map(regionIdOf).filter(id => !skippedRegions.has(id));
  
  // Processing States
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [processStatus, setProcessStatus] = useState('');
  const [processDone, setProcessDone] = useState(false);
  const [processError, setProcessError] = useState('');
  const [processWarning, setProcessWarning] = useState('');
  const [summaryData, setSummaryData] = useState<{ totalBills: number; grandTotal: number; savedToSupabase?: boolean } | null>(null);

  // Grid / Viewer States
  const [showGrid, setShowGrid] = useState(false);
  const [bills, setBills] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalCustomers, setTotalCustomers] = useState(0);

  // Single Customer Breakup Modal
  const [breakupCustomer, setBreakupCustomer] = useState<any | null>(null);
  const [breakupLines, setBreakupLines] = useState<BillingLineItem[]>([]);
  const [isLoadingBreakup, setIsLoadingBreakup] = useState(false);

  // Single Customer Print Slip Dialog
  const [selectedBillForPrint, setSelectedBillForPrint] = useState<any | null>(null);
  const [slipPrintMode, setSlipPrintMode] = useState<'detail' | 'simple'>('simple');

  // Load regions
  useEffect(() => {
    fetch('/api/regions')
      .then(r => r.json())
      .then(d => {
        const regionName = (r: any) => String(r.name || r.region_name || '');
        const list = (d.regions || [])
          .filter((r: any) => !/^\s*z/i.test(regionName(r)))
          .sort((a: any, b: any) => regionName(a).localeCompare(regionName(b), undefined, { numeric: true, sensitivity: 'base' }));
        setRegions(list);
        const OFF_BY_DEFAULT = ['court', 'munnabhai', 'temp', 'ug', 'nagar'];
        setSkippedRegions(new Set(list.filter((r: any) => OFF_BY_DEFAULT.includes(regionName(r).trim().toLowerCase())).map((r: any) => Number(r.region_id || r.id))));
      })
      .catch(() => {});
  }, []);

  const singleId = singleMode ? selectedCust?.customer_id : undefined;

  const handleCustomerSearch = async (query: string) => {
    setCustQuery(query);
    setSelectedCust(null);
    setProcessDone(false);
    setProcessError('');
    const q = query.trim();
    if (!q) {
      setCustSuggestions([]);
      return;
    }
    try {
      const res = await fetch(`/api/customers?search=${encodeURIComponent(q)}&limit=15&open=1`);
      const data = await res.json();
      setCustSuggestions(data.customers || []);
      setHighlightedCust(0);
    } catch (err) {
      console.warn('Customer search error:', err);
    }
  };

  const handleSelectCustomer = (cust: any) => {
    setSelectedCust(cust);
    setCustQuery(String(cust.customer_id));
    setCustSuggestions([]);
  };

  const fetchSingleBill = async (customerId: number) => {
    const res = await fetch(`/api/billing?customer_id=${customerId}&month=${month}&year=${selectedYear}`);
    const data = await res.json();
    setBills(data.bill ? [data.bill] : []);
    setTotalCustomers(data.bill ? 1 : 0);
  };

  // Execute Bill Processing (Matching VB6 BillProcessing screenshot_14.jpg)
  const handleProcess = async () => {
    const startedAt = Date.now();
    if (selectedRegion === 'all' && !singleId && pickedRegionIds.length === 0) {
      setProcessError('Tick at least one region to bill.');
      return;
    }
    setIsProcessing(true);
    setProcessDone(false);
    setProcessError('');
    setProcessWarning('');
    setProgress(15);
    setProcessStatus(`Calculating date-effective rates, holidays & subscriptions for ${month}...`);

    try {
      setTimeout(() => setProgress(40), 200);
      setTimeout(() => setProgress(75), 500);

      // 1. Process via API POST
      const res = await fetch('/api/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month,
          year: selectedYear,
          region_id: selectedRegion,
          region_ids: selectedRegion === 'all' && !singleId ? pickedRegionIds : undefined,
          customer_id: singleId,
          commitToDb: commitToDatabase
        })
      });
      const data = await readBillReply(res);
      setProcessWarning([data.warning, data.later_bills_updated].filter(Boolean).join(' '));

      if (singleId) {
        await fetchSingleBill(singleId);
        setProgress(100);
        setSummaryData({ totalBills: 1, grandTotal: data.grand_total || 0, savedToSupabase: data.saved_to_supabase });
        setProcessStatus(`${month} bill ${data.saved_to_supabase ? 'generated and saved' : 'calculated, not saved,'} for ${selectedCust.name_eng || `#${singleId}`}.`);
        setProcessDone(true);
        setShowGrid(true);
        return;
      }

      const pageSize = selectedRegion === 'all' ? 200 : 1000;
      // 2. Load bills for preview (full list for single region, paginated for all regions)
      const gridRes = await fetch(`/api/billing?month=${month}&year=${selectedYear}&region_id=${selectedRegion}${selectedRegion === 'all' ? `&region_ids=${pickedRegionIds.join(',')}` : ''}&page=1&limit=${pageSize}`);
      const gridData = await gridRes.json();

      setProgress(100);
      setBills(gridData.bills || []);
      setTotalCustomers(gridData.total_customers || data.total_customers || 0);
      setSummaryData({
        totalBills: data.total_bills_generated || gridData.total_customers || 0,
        grandTotal: data.grand_total || gridData.grand_total || 0,
        savedToSupabase: data.saved_to_supabase
      });
      setProcessStatus(`Bill Processing Complete! ${data.total_bills_generated || gridData.total_customers} bills calculated successfully.`);
      setProcessDone(true);
    } catch (err: any) {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      const where = singleId ? `customer #${singleId}` : selectedRegion === 'all' ? 'All Regions' : `region ${selectedRegion}`;
      let message = billErrorText(err, month);
      // After a failed save, tell staff how many bills of this month are really saved now
      if (commitToDatabase && !singleId) {
        try {
          const check = await fetch(`/api/billing?month=${month}&year=${selectedYear}&region_id=${selectedRegion}${selectedRegion === 'all' ? `&region_ids=${pickedRegionIds.join(',')}` : ''}&page=1&limit=1`);
          const saved = await check.json();
          if (check.ok && saved.total_customers !== undefined) message += ` Saved ${month} bills right now: ${saved.total_customers}.`;
        } catch {}
      }
      const stamp = new Date().toLocaleString('en-IN');
      console.error('Bill run failed', { where, month, year: selectedYear, seconds, error: err?.message });
      setProcessError(`${message} [${where}, ${month} ${selectedYear}, after ${seconds}s, ${stamp}]`);
      setProcessStatus('Bill run did not finish.');
      setProgress(0);
    } finally {
      setIsProcessing(false);
    }
  };

  // Fetch paginated / searched bills when grid is open
  const fetchBillsPage = async (p: number, s: string) => {
    try {
      if (singleId) {
        await fetchSingleBill(singleId);
        return;
      }
      const pageSize = selectedRegion === 'all' ? 200 : 1000;
      const query = `/api/billing?month=${month}&year=${selectedYear}&region_id=${selectedRegion}&search=${encodeURIComponent(s)}&page=${p}&limit=${pageSize}`;
      const res = await fetch(query);
      const data = await res.json();
      setBills(data.bills || []);
      setTotalCustomers(data.total_customers || 0);
    } catch (err) {
      console.error(err);
    }
  };

  // Auto-refresh bills when month, year, or region changes if grid is open
  useEffect(() => {
    if (showGrid) {
      fetchBillsPage(1, searchQuery);
      setPage(1);
    }
  }, [month, selectedYear, selectedRegion, showGrid, singleId]);

  // Open Breakup Modal
  const handleOpenBreakup = async (bill: any) => {
    setBreakupCustomer(bill);
    setIsLoadingBreakup(true);
    try {
      const targetMonth = bill.month || month;
      const targetYear = bill.year || selectedYear;
      const res = await fetch(`/api/billing?customer_id=${bill.customer_id}&month=${targetMonth}&year=${targetYear}`);
      const data = await res.json();
      setBreakupLines(data.breakup || []);
      if (data.bill) {
        setBreakupCustomer(data.bill);
      }
    } catch (err) {
      console.error('Error fetching breakup:', err);
    } finally {
      setIsLoadingBreakup(false);
    }
  };

  const pageSize = selectedRegion === 'all' ? 200 : 1000;
  const totalPages = Math.ceil(totalCustomers / pageSize) || 1;

  const breakupRoundOff = breakupCustomer?.current_month_charges !== undefined
    ? billRoundOff(breakupCustomer.total_payable, breakupCustomer.current_month_charges + (breakupCustomer.previous_due || 0) - (breakupCustomer.paid_this_month || 0))
    : 0;
  const slipRoundOff = selectedBillForPrint
    ? billRoundOff(
        selectedBillForPrint.total_payable,
        (selectedBillForPrint.previous_due || 0) + (selectedBillForPrint.paper_amount || 0) + (selectedBillForPrint.delivery_amount || 0)
          - (selectedBillForPrint.discount_amount || 0) - (selectedBillForPrint.paid_this_month || 0)
      )
    : 0;

  return (
    <div className={`relative w-full ${showGrid ? 'max-w-[920px]' : 'max-w-[600px]'} max-h-[calc(100vh-60px)] sm:max-h-[calc(100vh-70px)] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl flex flex-col font-tahoma select-none overflow-hidden my-auto shrink-0 transition-all duration-200`}>
      
      {/* Title Bar matching screenshot_14.jpg */}
      <div className="d2-title bg-gradient-to-r from-[#0A246A] to-[#A6CAF0] text-white px-2 py-1 flex items-center justify-between font-bold text-xs shrink-0">
        <div className="flex items-center gap-1.5">
          <img 
            src="/legacy_images/paper.ico" 
            alt="ico" 
            className="w-4 h-4" 
            onError={(e) => (e.currentTarget.style.display = 'none')} 
          />
          <span>Bill Processing & Monthly Generation (बिल जेनरेशन)</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onClose} className="w-4 h-4 bg-[#ECE9D8] text-black font-bold text-[10px] flex items-center justify-center border border-black hover:bg-red-600 hover:text-white cursor-pointer">✕</button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0">
        {/* Main Authentic Bill Processing Bar (screenshot_14.jpg) */}
        <div className="p-4 bg-white border border-t-[#808080] border-l-[#808080] border-r-white border-b-white m-3 space-y-3">

        {/* Region run or one customer */}
        <div className="flex items-center gap-4 text-xs font-bold text-[#000080]">
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="radio"
              checked={!singleMode}
              onChange={() => { setSingleMode(false); setProcessDone(false); setProcessError(''); setProcessWarning(''); setShowGrid(false); }}
            />
            Region Wise
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="radio"
              checked={singleMode}
              onChange={() => { setSingleMode(true); setProcessDone(false); setProcessError(''); setProcessWarning(''); setShowGrid(false); }}
            />
            Single Customer
          </label>
        </div>

        {/* Row 1: Region, Month, Year & Process Button */}
        <div className="grid grid-cols-12 gap-2 items-center text-xs">

          {/* Region Dropdown, or the customer when billing one */}
          {singleMode ? (
            <div className="col-span-5 flex items-center gap-1.5">
              <label className="font-bold text-[#800000] text-xs shrink-0">Customer:</label>
              <input
                type="text"
                placeholder="Customer ID or name"
                value={custQuery}
                onChange={(e) => handleCustomerSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (custSuggestions.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setHighlightedCust(prev => (prev + 1) % custSuggestions.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlightedCust(prev => (prev - 1 + custSuggestions.length) % custSuggestions.length);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSelectCustomer(custSuggestions[highlightedCust]);
                  } else if (e.key === 'Escape' && custSuggestions.length) {
                    e.preventDefault();
                    setCustSuggestions([]);
                  }
                }}
                className="w-full px-1.5 py-1 border border-[#7F9DB9] bg-white font-bold text-slate-900 outline-none text-xs"
                autoFocus
              />
            </div>
          ) : (
            <div className="col-span-5 flex items-center gap-1.5">
              <label className="font-bold text-[#000080] text-xs shrink-0">Region:</label>
              <select
                value={selectedRegion}
                onChange={(e) => { setSelectedRegion(e.target.value); setProcessDone(false); }}
                className="w-full px-1.5 py-1 border border-[#808080] bg-white font-bold text-slate-900 outline-none text-xs"
              >
                <option value="all">All Regions (सभी क्षेत्र)</option>
                {regions.map(r => (
                  <option key={r.region_id || r.id} value={r.region_id || r.id}>
                    {r.name || r.region_name || `Region ${r.region_id}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Month Dropdown */}
          <div className="col-span-3 flex items-center gap-1.5">
            <label className="font-bold text-[#000080] text-xs shrink-0">Month:</label>
            <select 
              value={month}
              onChange={(e) => { setMonth(e.target.value); setProcessDone(false); }}
              className="w-full px-1.5 py-1 border border-[#808080] bg-white font-bold text-[#8B0000] outline-none text-xs"
            >
              {MONTHS.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>

          {/* Year Dropdown */}
          <div className="col-span-2 flex items-center gap-1">
            <select 
              value={selectedYear}
              onChange={(e) => { setSelectedYear(e.target.value); setProcessDone(false); }}
              className="w-full px-1 py-1 border border-[#808080] bg-white font-bold text-slate-900 outline-none text-xs"
            >
              {FINANCIAL_YEARS.map(y => (
                <option key={y.value} value={y.value}>{y.label}</option>
              ))}
            </select>
          </div>

          {/* Process Button matching screenshot_14.jpg */}
          <div className="col-span-2 flex justify-end">
            <button 
              onClick={handleProcess}
              disabled={isProcessing || (singleMode && !selectedCust)}
              className="w-full py-1 bg-gradient-to-b from-[#E0F7FA] to-[#B2EBF2] hover:from-[#B2EBF2] hover:to-[#80DEEA] border border-[#00838F] shadow-sm transform -skew-x-6 cursor-pointer flex items-center justify-center gap-1 text-xs font-bold text-black disabled:opacity-50"
            >
              <span className="transform skew-x-6 flex items-center gap-1">
                <img src="/legacy_images/paper.ico" alt="ico" className="w-3.5 h-3.5" onError={(e) => (e.currentTarget.style.display = 'none')} />
                <u>P</u>rocess
              </span>
            </button>
          </div>

        </div>

        {/* Customer picked or matching customers */}
        {singleMode && selectedCust && (
          <div className="text-xs font-bold text-blue-900 bg-blue-50 px-2 py-1 border border-blue-200">
            ✓ #{selectedCust.customer_id} {selectedCust.name_eng}{selectedCust.name_hindi ? ` (${selectedCust.name_hindi})` : ''}
          </div>
        )}
        {singleMode && custSuggestions.length > 0 && (
          <div className="border-2 border-[#0A246A] max-h-44 overflow-y-auto text-xs">
            {custSuggestions.map((cust, idx) => (
              <div
                key={cust.customer_id}
                onClick={() => handleSelectCustomer(cust)}
                onMouseEnter={() => setHighlightedCust(idx)}
                className={`px-2.5 py-1 cursor-pointer font-bold border-b border-slate-100 flex items-center justify-between ${idx === highlightedCust ? 'bg-[#0A246A] text-white' : 'text-slate-900'}`}
              >
                <span className="truncate pr-2">{cust.name_eng}{cust.name_hindi ? ` (${cust.name_hindi})` : ''}</span>
                <span className="font-mono shrink-0">#{cust.customer_id}</span>
              </div>
            ))}
          </div>
        )}

        {/* All Regions: tick the regions to bill */}
        {selectedRegion === 'all' && !singleMode && regions.length > 0 && (
          <div className="border border-[#808080] bg-white p-2 text-xs">
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-[#000080]">Regions to bill ({pickedRegionIds.length} of {regions.length})</span>
              <span className="flex gap-2">
                <button type="button" onClick={() => setSkippedRegions(new Set())} className="px-2 py-0.5 border border-[#808080] bg-[#ECE9D8] font-bold cursor-pointer">Tick all</button>
                <button type="button" onClick={() => setSkippedRegions(new Set(regions.map(regionIdOf)))} className="px-2 py-0.5 border border-[#808080] bg-[#ECE9D8] font-bold cursor-pointer">Untick all</button>
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-x-3 gap-y-0.5 max-h-[140px] overflow-y-auto">
              {regions.map(r => {
                const id = regionIdOf(r);
                return (
                  <label key={id} className="flex items-center gap-1 cursor-pointer font-bold text-slate-800 select-none">
                    <input type="checkbox" checked={!skippedRegions.has(id)}
                      onChange={e => { const next = new Set(skippedRegions); if (e.target.checked) next.delete(id); else next.add(id); setSkippedRegions(next); setProcessDone(false); }} />
                    <span className="truncate">{r.name || r.region_name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Database Sync Option */}
        <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[11px] text-slate-600">
          <label className="flex items-center gap-1.5 cursor-pointer font-bold select-none text-slate-800">
            <input 
              type="checkbox" 
              checked={commitToDatabase} 
              onChange={(e) => setCommitToDatabase(e.target.checked)}
              className="cursor-pointer"
            />
            <Database className="w-3.5 h-3.5 text-blue-700" />
            <span>Save & Commit generated bills to live Supabase Database (bill / billno tables)</span>
          </label>
        </div>

        {/* Progress Bar & Status */}
        {isProcessing && (
          <div className="space-y-1 pt-1">
            <div className="w-full bg-slate-200 h-3 border border-slate-400 overflow-hidden">
              <div 
                className="bg-blue-600 h-full transition-all duration-300"
                style={{ width: `${progress}%` }}
              ></div>
            </div>
            <p className="text-[11px] font-bold text-blue-900 text-center animate-pulse">{processStatus}</p>
          </div>
        )}

        {processError && (
          <div className="text-xs font-bold text-red-800 bg-red-50 px-2 py-1 border border-red-300">{processError}</div>
        )}
        {processWarning && (
          <div className="text-xs font-bold text-amber-900 bg-amber-50 px-2 py-1 border border-amber-400">{processWarning}</div>
        )}

        {/* Completion Card & Quick Actions */}
        {processDone && (
          <div className="bg-[#ECE9D8] p-3 border border-[#808080] space-y-2 select-none">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-emerald-800 font-bold text-xs">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>{processStatus}</span>
              </div>
              <span className="text-xs font-black font-mono text-blue-900">
                Grand Total: <strong className="text-sm">₹{summaryData?.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button 
                onClick={() => setShowGrid(!showGrid)}
                className="px-3 py-1 bg-white hover:bg-blue-50 border border-blue-600 text-blue-900 font-bold text-xs cursor-pointer flex items-center gap-1"
              >
                <Eye className="w-3.5 h-3.5 text-blue-700" />
                <span>{showGrid ? 'Hide Bills List' : 'View Generated Bills & Breakup'}</span>
              </button>

              <button
                onClick={() => (onPrintBills
                  // Bill Printing opens on what was just billed: the same region, or the same customer, and month
                  ? onPrintBills(singleMode && selectedCust
                    ? { report: 'bill_print_single', customerId: Number(selectedCust.customer_id), customerName: String(selectedCust.name_eng || selectedCust.name || ''), month, startYear: Number(String(selectedYear).slice(0, 4)) }
                    : { report: 'bill_print_region', region: selectedRegion, month, startYear: Number(String(selectedYear).slice(0, 4)) })
                  : window.print())}
                title="Bill Printing खुलेगा: वहाँ से 4-in-1 A4 बिल छापें"
                className="px-3 py-1 bg-[#0A246A] hover:bg-[#000080] text-white font-bold text-xs cursor-pointer flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Invoices / Slips</span>
              </button>
            </div>
          </div>
        )}

      </div>

      {/* Expandable Bills Ledger Grid when user clicks "View Generated Bills" */}
      {showGrid && (
        <div className="flex-1 px-3 pb-3 flex flex-col justify-between overflow-hidden">
          
          {/* Search Toolbar */}
          <div className="flex items-center justify-between pb-1 text-xs">
            <span className="font-bold text-slate-700 text-[11px]">
              Showing {bills.length} bills on page {page} of {totalPages} (Total Customers: {totalCustomers})
            </span>

            <div className="flex items-center gap-1 bg-white px-2 py-0.5 border border-slate-400">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input 
                type="text"
                placeholder="Search Customer / Hindi / Phone..."
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  setPage(1);
                  fetchBillsPage(1, val);
                }}
                className="outline-none text-xs w-56 font-bold"
              />
            </div>
          </div>

          {/* Grid Table */}
          <div className="flex-1 bg-white vb-grid overflow-auto border border-[#808080]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#ECE9D8] border-b border-[#808080]">
                <tr>
                  <th className="p-1.5 border text-center">Cust ID</th>
                  <th className="p-1.5 border text-center">Bill No</th>
                  <th className="p-1.5 border text-left">Customer Name (Hindi/Eng)</th>
                  <th className="p-1.5 border text-left">Region</th>
                  <th className="p-1.5 border text-right">Previous Due</th>
                  <th className="p-1.5 border text-right">Current Papers</th>
                  <th className="p-1.5 border text-right">Delivery</th>
                  <th className="p-1.5 border text-right">Discount</th>
                  <th className="p-1.5 border text-right">Total Payable</th>
                  <th className="p-1.5 border text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((b, idx) => (
                  <tr key={idx} className="border-b hover:bg-blue-50 text-[11px]">
                    <td className="p-1 border-r font-mono text-center font-bold text-slate-700 bg-slate-50">#{b.customer_id}</td>
                    <td className="p-1 border-r font-mono text-center font-bold text-blue-900">#{b.bill_no}</td>
                    <td className="p-1 border-r font-bold text-blue-900">
                      <div>{b.name_eng}</div>
                      {b.customer_hindi && <div className="text-[10px] text-slate-500 font-normal">{b.customer_hindi}</div>}
                    </td>
                    <td className="p-1 border-r text-slate-700 text-[10px]">{b.region_name}</td>
                    <td className="p-1 border-r text-right font-mono text-slate-700">₹{b.previous_due?.toFixed(2)}</td>
                    <td className="p-1 border-r text-right font-mono font-bold text-slate-800">₹{b.paper_amount?.toFixed(2)}</td>
                    <td className="p-1 border-r text-right font-mono text-slate-600">₹{b.delivery_amount?.toFixed(2)}</td>
                    <td className="p-1 border-r text-right font-mono text-rose-700">
                      {b.discount_amount ? `-₹${b.discount_amount?.toFixed(2)}` : '₹0.00'}
                    </td>
                    <td className="p-1 border-r text-right font-mono font-bold text-blue-900 bg-blue-50/50">
                      ₹{b.total_payable?.toFixed(2)}
                    </td>
                    <td className="p-1 text-center">
                      <div className="flex items-center justify-center gap-1">
                        <button 
                          onClick={() => handleOpenBreakup(b)}
                          className="px-1.5 py-0.5 bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-900 font-bold rounded-xs text-[10px] cursor-pointer flex items-center gap-0.5"
                          title="View Exact SQL Line Breakup"
                        >
                          <Eye className="w-2.5 h-2.5" />
                          <span>Breakup</span>
                        </button>
                        <button 
                          onClick={() => setSelectedBillForPrint(b)}
                          className="px-1.5 py-0.5 bg-blue-100 hover:bg-blue-200 border border-blue-400 text-blue-900 font-bold rounded-xs text-[10px] cursor-pointer"
                        >
                          Slip
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="pt-2 flex items-center justify-between text-xs font-bold">
            <div className="flex items-center gap-2">
              <button 
                onClick={() => { const p = Math.max(1, page - 1); setPage(p); fetchBillsPage(p, searchQuery); }}
                disabled={page === 1}
                className="px-2 py-0.5 bg-white border border-slate-400 disabled:opacity-50 cursor-pointer"
              >
                <ChevronLeft className="w-3 h-3" />
              </button>
              <span>Page {page} of {totalPages}</span>
              <button 
                onClick={() => { const p = Math.min(totalPages, page + 1); setPage(p); fetchBillsPage(p, searchQuery); }}
                disabled={page >= totalPages}
                className="px-2 py-0.5 bg-white border border-slate-400 disabled:opacity-50 cursor-pointer"
              >
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
            
            <button 
              onClick={onClose} 
              className="px-4 py-1 bg-white hover:bg-red-50 text-red-800 border border-red-400 font-bold cursor-pointer"
            >
              Close
            </button>
          </div>

        </div>
      )}

      {/* Breakup Modal */}
      {breakupCustomer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="d2-window w-full max-w-2xl bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-black border-b-black shadow-2xl p-3 flex flex-col max-h-[85vh]">
            
            <div className="d2-title bg-[#0A246A] text-white px-2 py-1 flex items-center justify-between font-bold text-xs mb-2">
              <span>Itemized Billing Breakup - Customer #{breakupCustomer.customer_id}: {breakupCustomer.name_eng}</span>
              <button onClick={() => setBreakupCustomer(null)} className="w-4 h-4 bg-[#ECE9D8] text-black font-bold text-[10px] flex items-center justify-center">✕</button>
            </div>

            <div className="bg-white p-2 vb-box-inset flex-1 overflow-auto">
              {isLoadingBreakup ? (
                <div className="p-8 text-center text-slate-400">Loading itemized breakup...</div>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-[#ECE9D8] sticky top-0">
                    <tr>
                      <th className="p-1.5 border text-left">Sort</th>
                      <th className="p-1.5 border text-left">Item Name</th>
                      <th className="p-1.5 border text-right">Rate</th>
                      <th className="p-1.5 border text-center">Qty</th>
                      <th className="p-1.5 border text-center">Days / Copies</th>
                      <th className="p-1.5 border text-right">Amount (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {breakupLines.map((item, idx) => (
                      <tr 
                        key={idx} 
                        className={`border-b text-[11px] ${
                          item.sort_order === 9 
                            ? 'bg-amber-100 font-bold text-blue-900 border-t-2 border-black' 
                            : item.sort_order === 4 
                            ? 'bg-blue-50 font-bold text-blue-950 border-t border-b border-blue-200' 
                            : item.sort_order === 5 
                            ? 'bg-slate-50 italic text-slate-700' 
                            : item.sort_order === 3 
                            ? 'text-rose-700 font-semibold' 
                            : 'hover:bg-blue-50'
                        }`}
                      >
                        <td className="p-1 border-r text-center font-mono">{item.sort_order}</td>
                        <td className="p-1 border-r font-bold">{item.item}</td>
                        <td className="p-1 border-r text-right font-mono">{item.rate !== null ? `₹${item.rate.toFixed(2)}` : '-'}</td>
                        <td className="p-1 border-r text-center font-mono">{item.qty !== null ? item.qty : '-'}</td>
                        <td className="p-1 border-r text-center font-mono font-bold text-indigo-900">{item.days_or_copies !== null ? item.days_or_copies : '-'}</td>
                        <td className="p-1 text-right font-mono font-bold">
                          {item.amount < 0 ? `-₹${Math.abs(item.amount).toFixed(2)}` : `₹${item.amount.toFixed(2)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex justify-between items-center pt-2 text-xs font-bold border-t border-[#808080]">
              <div className="flex gap-3 items-center flex-wrap">
                <span>Papers: <strong className="text-slate-800 font-mono">₹{(breakupCustomer.paper_amount !== undefined ? breakupCustomer.paper_amount : ((breakupCustomer.current_month_charges || 0) - (breakupCustomer.delivery_amount || 0)))?.toFixed(2)}</strong></span>
                {Boolean(breakupCustomer.delivery_amount && breakupCustomer.delivery_amount > 0) && (
                  <span>+ Delivery: <strong className="text-amber-800 font-mono">₹{breakupCustomer.delivery_amount?.toFixed(2)}</strong></span>
                )}
                {Boolean(breakupCustomer.discount_amount && breakupCustomer.discount_amount > 0) && (
                  <span>- Discount: <strong className="text-rose-800 font-mono">₹{breakupCustomer.discount_amount?.toFixed(2)}</strong></span>
                )}
                <span>= Current Month: <strong className="text-emerald-800 font-mono">₹{breakupCustomer.current_month_charges !== undefined ? breakupCustomer.current_month_charges.toFixed(2) : (breakupCustomer.total_payable - (breakupCustomer.previous_due || 0)).toFixed(2)}</strong></span>
                <span>Previous Due: <strong className="text-slate-700 font-mono">₹{breakupCustomer.previous_due?.toFixed(2)}</strong></span>
                {Boolean(breakupCustomer.paid_this_month && breakupCustomer.paid_this_month > 0) && (
                  <span>- Paid: <strong className="text-rose-800 font-mono">₹{breakupCustomer.paid_this_month?.toFixed(2)}</strong></span>
                )}
                {breakupRoundOff !== 0 && (
                  <span>Round Off: <strong className="text-slate-700 font-mono">{formatRoundOff(breakupRoundOff)}</strong></span>
                )}
                <span className="text-sm">Total Payable: <strong className="text-blue-900 font-mono">₹{breakupCustomer.total_payable?.toFixed(2)}</strong></span>
              </div>
              <button 
                onClick={() => setBreakupCustomer(null)}
                className="px-4 py-1 bg-white border border-[#808080] hover:bg-slate-100 cursor-pointer shadow-xs shrink-0"
              >
                Close
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Bill Slip Print Modal (2-Part Invoice: Customer Slip + Office Counterfoil) */}
      {selectedBillForPrint && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 font-mono">
          <div ref={slipRef} className="w-full max-w-md bg-white border-2 border-black p-4 text-xs shadow-2xl space-y-3">
            
            {/* Format Selector on top of Slip */}
            <div className="flex items-center justify-between bg-slate-100 p-1.5 border border-slate-300 print:hidden text-[11px]">
              <span className="font-bold text-slate-800">Format (प्रारूप):</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setSlipPrintMode('simple')}
                  className={`px-2 py-0.5 font-bold cursor-pointer rounded-xs ${
                    slipPrintMode === 'simple' ? 'bg-blue-700 text-white' : 'bg-white border text-slate-700'
                  }`}
                >
                  Simple (सरल)
                </button>
                <button
                  type="button"
                  onClick={() => setSlipPrintMode('detail')}
                  className={`px-2 py-0.5 font-bold cursor-pointer rounded-xs ${
                    slipPrintMode === 'detail' ? 'bg-blue-700 text-white' : 'bg-white border text-slate-700'
                  }`}
                >
                  Detail (विस्तृत)
                </button>
              </div>
            </div>

            {/* Part 1: Customer Invoice */}
            <div className="border-b-2 border-dashed border-black pb-3 space-y-1">
              <div className="text-center pb-1 border-b">
                <h2 className="font-black text-sm uppercase">ARYAN NEWS AGENCY</h2>
                <p className="text-[10px]">Beawar, Rajasthan • Newspaper Distributors</p>
                <p className="text-[11px] font-bold text-blue-900 mt-0.5">CUSTOMER BILL - {selectedBillForPrint.month} {selectedBillForPrint.year}</p>
              </div>

              <div className="flex justify-between text-[11px]">
                <span><strong>Bill No:</strong> #{selectedBillForPrint.bill_no}</span>
                <span><strong>Cust ID:</strong> #{selectedBillForPrint.customer_id}</span>
              </div>
              <div className="text-[11px]">
                <strong>Name:</strong> {selectedBillForPrint.name_eng}
                {selectedBillForPrint.customer_hindi && <span className="text-[10px] text-slate-600 block">{selectedBillForPrint.customer_hindi}</span>}
              </div>

              <div className="border-t border-b py-1.5 space-y-0.5 text-[11px]">
                <div className="flex justify-between">
                  <span>Previous Due (बकाया):</span>
                  <span>₹{selectedBillForPrint.previous_due?.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Current Papers (चालू माह):</span>
                  <span>
                    ₹{slipPrintMode === 'simple' 
                      ? ((selectedBillForPrint.paper_amount || 0) + (selectedBillForPrint.delivery_amount || 0)).toFixed(2)
                      : selectedBillForPrint.paper_amount?.toFixed(2)}
                  </span>
                </div>
                {slipPrintMode === 'detail' && (
                  <div className="flex justify-between">
                    <span>Delivery Charges:</span>
                    <span>₹{selectedBillForPrint.delivery_amount?.toFixed(2)}</span>
                  </div>
                )}
                {selectedBillForPrint.discount_amount > 0 && (
                  <div className="flex justify-between text-rose-700">
                    <span>Discount:</span>
                    <span>-₹{selectedBillForPrint.discount_amount?.toFixed(2)}</span>
                  </div>
                )}
                {selectedBillForPrint.paid_this_month > 0 && (
                  <div className="flex justify-between">
                    <span>Paid (जमा):</span>
                    <span>-₹{selectedBillForPrint.paid_this_month?.toFixed(2)}</span>
                  </div>
                )}
                {slipRoundOff !== 0 && (
                  <div className="flex justify-between">
                    <span>Round Off:</span>
                    <span>{formatRoundOff(slipRoundOff)}</span>
                  </div>
                )}
                <div className="flex justify-between font-black text-sm border-t pt-1">
                  <span>Total Payable (कुल देय):</span>
                  <span>₹{selectedBillForPrint.total_payable?.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Part 2: Office Counterfoil */}
            <div className="space-y-1 text-[10px]">
              <div className="text-center font-bold text-[10px] text-slate-600 uppercase">
                --- Office Collection Counterfoil ---
              </div>
              <div className="flex justify-between">
                <span>Bill: #{selectedBillForPrint.bill_no} | Cust: #{selectedBillForPrint.customer_id}</span>
                <span>Due: <strong>₹{selectedBillForPrint.total_payable?.toFixed(2)}</strong></span>
              </div>
              <div>Customer: {selectedBillForPrint.name_eng}</div>
              <div className="flex justify-between pt-1 border-t border-slate-300 text-slate-500">
                <span>Receiver Sig: ____________</span>
                <span>Date: ___/___/2026</span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 print:hidden border-t">
              <button
                onClick={() => printSheet(slipRef.current, `Bill ${selectedBillForPrint.bill_no} - ${selectedBillForPrint.name_eng || ''}`)}
                className="px-4 py-1 bg-[#0A246A] text-white font-bold text-xs cursor-pointer"
              >
                Print Slip
              </button>
              <button 
                onClick={() => setSelectedBillForPrint(null)}
                className="px-4 py-1 bg-slate-200 hover:bg-slate-300 text-black font-bold text-xs cursor-pointer"
              >
                Close
              </button>
            </div>

          </div>
        </div>
      )}

      </div>
    </div>
  );
}
