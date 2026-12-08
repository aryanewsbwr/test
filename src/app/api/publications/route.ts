import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { refuseWithout } from '@/lib/auth';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { cleanOrTransliterateHindi } from '@/lib/transliteration';
import { getEffectiveWeekdayRates } from '@/lib/rateEngine';
import { parseDateToIso } from '@/lib/discontinueEngine';
import { fetchAllRows, fetchPublications, nextId, replaceBaseRates } from '@/lib/publicationsData';

export const dynamic = 'force-dynamic';

const stopEnd = (d: any): string => String(d.oc_date || d.to_date || d.ToDate || '').split('T')[0];

export async function GET(request: NextRequest) {
  if (isWarmCall(request)) return warmReply(); // keep-awake, no data (lib/warm)
  try {
    const { searchParams } = new URL(request.url);
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const statusFilter = (searchParams.get('status') || 'all').trim().toLowerCase();
    const withRates = searchParams.get('with_rates') !== 'false';
    const order = (searchParams.get('order') || 'desc').toLowerCase();

    let pubs = await fetchPublications();
    // Rates come only from the database, so a change deleted there no longer counts
    const [dbRates, dbChanges] = await Promise.all([fetchAllRows('rate', 'id'), fetchAllRows('ratechange', 'id')]);
    const rates = dbRates.map((r: any) => ({ publica_id: r.publica_id, dayofweek: r.dayofweek, rate: Number(r.rate) }));
    const ratechanges = dbChanges.map((r: any) => {
      const day = (r.effective_date || '').split('T')[0];
      return { publica_id: r.publica_id, dayofweek: r.dayofweek, oldrate: Number(r.oldrate || 0), new_rate: Number(r.newrate || 0), dated: day, effective_date: day };
    });

    const pubdis = await fetchAllRows('publicationdis', 'id');
    // Strictly purge any corrupt or NaN publications
    pubs = pubs.filter((p: any) => {
      const pid = Number(p.publica_id ?? p.publication_id);
      const name = String(p.public_name || p.name || '');
      return pid && !isNaN(pid) && pid > 0 && name.length > 0 && !name.toLowerCase().includes('nan');
    });

    const todayIso = new Date().toISOString().split('T')[0];

    const enriched = pubs.map((p: any) => {
      // An English paper or magazine has no Hindi name, as in the old software; none is guessed
      const decodedHindi = String(p.pub_hindi || '').trim() ? cleanOrTransliterateHindi(p.pub_hindi, p.public_name) : '';
      const effectiveRates = withRates ? getEffectiveWeekdayRates(p.publica_id, '2099-12-31', rates, ratechanges, p.magzine_day) : null;
      
      // A stop counts while it runs today or later, the same dates billing goes by
      const disc = pubdis
        .filter((d: any) => (d.publica_id || d.Publica_id) === p.publica_id && stopEnd(d) >= todayIso)
        .sort((a: any, b: any) => stopEnd(b).localeCompare(stopEnd(a)))[0];
      const toDate = disc ? stopEnd(disc) : null;
      const fromDate = disc ? (disc.entry_date || disc.from_date || disc.FromDate) : null;
      // Closed with no end (to 2049 or later, as Publication Discontinue saves it) counts as closed for good
      const isPermanent = !!(disc && (disc.is_permanent || toDate! >= '2049-01-01'));
      const isClosed = !!disc;

      return {
        ...p,
        pub_hindi: decodedHindi,
        current_rates: effectiveRates,
        today_rate: effectiveRates ? effectiveRates[new Date().getDay() + 1] : 5.0,
        is_closed: isClosed,
        is_permanent: isPermanent,
        closed_from: isClosed ? fromDate : null,
        closed_to: isClosed ? toDate : null
      };
    });

    let filtered = enriched;
    // ?open=1: leave out papers closed for good (for every screen except the publication masters)
    if (searchParams.get('open') === '1') filtered = filtered.filter((p: any) => !(p.is_closed && p.is_permanent));
    if (statusFilter === 'active') {
      filtered = filtered.filter((p: any) => !p.is_closed);
    } else if (statusFilter === 'closed') {
      filtered = filtered.filter((p: any) => p.is_closed);
    } else if (statusFilter === 'permanent') {
      filtered = filtered.filter((p: any) => p.is_permanent);
    }

    if (search) {
      filtered = filtered.filter((p: any) =>
        p.public_name?.toLowerCase().includes(search) ||
        p.pub_hindi?.includes(search) ||
        p.publica_id?.toString() === search ||
        p.abrv?.toLowerCase().includes(search)
      );
    }

    if (order === 'desc') {
      filtered.sort((a: any, b: any) => b.publica_id - a.publica_id);
    } else if (order === 'asc') {
      filtered.sort((a: any, b: any) => a.publica_id - b.publica_id);
    } else if (order === 'alpha' || order === 'name') {
      filtered.sort((a: any, b: any) => (a.public_name || '').localeCompare(b.public_name || '', undefined, { sensitivity: 'base' }));
    }

    return NextResponse.json({
      total: filtered.length,
      active_count: enriched.filter((p: any) => !p.is_closed).length,
      closed_count: enriched.filter((p: any) => p.is_closed).length,
      permanent_count: enriched.filter((p: any) => p.is_permanent).length,
      publications: filtered
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_access_master');
  if (refused) return refused;
  try {
    const body = await request.json();
    const {
      is_new = false,
      publica_id,
      public_name,
      pub_hindi,
      type_p = 'Daily',
      publish_id = 1,
      abrv = '',
      circulation = 'Morning',
      duration = 'Daily',
      magzine_day = null,
      magzine_month = null,
      chr_del = 0,
      rates: customRates,
      is_closed = false,
      is_permanent = false,
      closed_from,
      closed_to,
      reopen = false
    } = body;

    if (!public_name || !public_name.trim()) {
      return NextResponse.json({ error: 'Publication Name is required' }, { status: 400 });
    }

    // A blank Hindi name is saved blank (an English publication), never a guess from the English
    const hindiName = String(pub_hindi || '').trim() ? cleanOrTransliterateHindi(pub_hindi, public_name) : '';
    const pubList = await fetchPublications();

    let finalPubId = publica_id ? parseInt(publica_id, 10) : 0;
    const isUpdate = !is_new && finalPubId > 0 && pubList.some((p: any) => p.publica_id === finalPubId);

    if (!isUpdate) {
      // Assign new unique ID checking both JSON and Supabase
      finalPubId = pubList.reduce((max: number, p: any) => Math.max(max, Number(p.publica_id) || 0), 0) + 1;
    }

    const pubRecord = {
      publica_id: finalPubId,
      public_name: public_name.trim(),
      pub_hindi: hindiName,
      type_p: type_p || 'Daily',
      publish_id: parseInt(publish_id, 10) || 1,
      abrv: abrv || public_name.slice(0, 4).toUpperCase(),
      circulation: circulation || 'Morning',
      duration: duration || 'Daily',
      magzine_day: magzine_day ? parseInt(magzine_day, 10) : null,
      magzine_month: magzine_month ? parseInt(magzine_month, 10) : null,
      chr_del: chr_del ? 1 : 0
    };

    // 1. Save to Supabase publication table, the list billing reads, before anything depends on it
    const { error: sbPubErr } = isUpdate
      ? await supabase.from('publication').update(pubRecord).eq('publica_id', finalPubId)
      : await supabase.from('publication').insert([pubRecord]);
    if (sbPubErr) throw new Error(`Could not save publication: ${sbPubErr.message}`);

    const todayIso = new Date().toISOString().split('T')[0];

    // 2. Save 7-day rates, and log them as a rate change from today
    if (customRates && typeof customRates === 'object') {
      await replaceBaseRates(finalPubId, customRates);

      let nextRcId = await nextId('ratechange');
      const rateChangeRows = Object.entries(customRates).map(([day, rate]) => ({
        id: nextRcId++,
        publica_id: finalPubId,
        oldrate: Number(rate),
        newrate: Number(rate),
        effective_date: todayIso,
        dayofweek: parseInt(day, 10)
      }));
      const { error: rcErr } = await supabase.from('ratechange').insert(rateChangeRows);
      if (rcErr) throw new Error(`Rates saved, but the rate change log was not: ${rcErr.message}`);
    }

    // 3. Handle Closed / Discontinue status in Supabase publicationdis. Billing reads these rows,
    // so a failure here must reach the screen. Ended stops are kept as history.
    const { data: stopRows, error: stopReadErr } = await supabase
      .from('publicationdis')
      .select('*')
      .eq('publica_id', finalPubId);
    if (stopReadErr) throw new Error(`Could not read publication stops: ${stopReadErr.message}`);
    const activeStops = (stopRows || []).filter((d: any) => stopEnd(d) >= todayIso);

    if (is_closed || is_permanent) {
      const fromD = parseDateToIso(closed_from) || todayIso;
      const toD = is_permanent ? '2099-12-31' : (parseDateToIso(closed_to) || '2050-03-31');
      const stopFields = { entry_date: fromD, oc_date: toD, dis_type: toD >= '2050-01-01' ? 'P' : 'T' };
      const { error: stopErr } = activeStops.length > 0
        ? await supabase.from('publicationdis').update(stopFields).eq('id', activeStops[0].id)
        : await supabase.from('publicationdis').insert([{ ...stopFields, publica_id: finalPubId, remark: 'Discontinued' }]);
      if (stopErr) throw new Error(`Could not save publication stop: ${stopErr.message}`);
    } else if (reopen) {
      const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
      for (const stop of activeStops) {
        const { error: stopErr } = String(stop.entry_date || '') > yesterday
          ? await supabase.from('publicationdis').delete().eq('id', stop.id)
          : await supabase.from('publicationdis').update({ oc_date: yesterday }).eq('id', stop.id);
        if (stopErr) throw new Error(`Could not reopen publication: ${stopErr.message}`);
      }
    }

    const fullRecord = {
      ...pubRecord,
      is_closed: !!is_closed,
      is_permanent: !!is_permanent,
      closed_from: is_closed ? (closed_from || todayIso) : null,
      closed_to: is_permanent ? '2099-12-31' : (is_closed ? (closed_to || '2050-03-31') : null),
      current_rates: customRates
    };

    return NextResponse.json({
      success: true,
      message: `Publication #${finalPubId} (${public_name}) ${isUpdate ? 'updated' : 'created'} successfully!`,
      publication: fullRecord
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_access_master');
  if (refused) return refused;
  try {
    const { searchParams } = new URL(request.url);
    const pubIdStr = searchParams.get('publica_id') || searchParams.get('id');

    if (!pubIdStr) {
      return NextResponse.json({ error: 'publica_id is required' }, { status: 400 });
    }

    const pubId = parseInt(pubIdStr, 10);

    // Deleting removes the rates, so a paper still on a subscription would bill at zero
    const { count: subCount, error: subErr } = await supabase
      .from('customer_detail')
      .select('customer_id', { count: 'exact', head: true })
      .eq('publica_id', pubId);
    if (subErr) throw new Error(`Could not check subscriptions: ${subErr.message}`);
    if ((subCount || 0) > 0) {
      return NextResponse.json({ error: `${subCount} subscriptions use this publication. Close it instead of deleting.` }, { status: 400 });
    }

    // 1. Delete from Supabase matching exact table schemas
    for (const table of ['rate', 'ratechange', 'publicationdis', 'publication']) {
      const { error: delErr } = await supabase.from(table).delete().eq('publica_id', pubId);
      if (delErr) throw new Error(`Could not delete from ${table}: ${delErr.message}`);
    }

    return NextResponse.json({
      success: true,
      message: `Publication #${pubId} deleted successfully.`
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
