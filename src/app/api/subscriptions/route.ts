import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { refuseWithout } from '@/lib/auth';
import { fetchPublications } from '@/lib/publicationsData';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { parseDateToIso } from '@/lib/discontinueEngine';
import { fyLabel } from '@/lib/financialYear';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (isWarmCall(request)) return warmReply(); // keep-awake, no data (lib/warm)
  try {
    const { searchParams } = new URL(request.url);
    const customerIdStr = searchParams.get('customer_id') || searchParams.get('customerId');
    const activeOnly = searchParams.get('active_only') === 'true';

    if (!customerIdStr) {
      return NextResponse.json({ subscriptions: [], total: 0, active_count: 0, discontinued_count: 0 });
    }

    const cid = parseInt(customerIdStr, 10);

    // Subscriptions, this customer's stops and paper-wide stops, all from the database
    const [pubs, subRes, dRes, cdRes, pdRes] = await Promise.all([
      fetchPublications(),
      supabase.from('customer_detail').select('*').eq('customer_id', cid),
      supabase.from('discontinue').select('*').eq('customer_id', cid),
      supabase.from('customer_discontinue').select('*').eq('customer_id', cid),
      supabase.from('publicationdis').select('*')
    ]);
    const failed = subRes.error || dRes.error || cdRes.error || pdRes.error;
    if (failed) throw new Error(`Could not read subscriptions: ${failed.message}`);
    const subs: any[] = subRes.data || [];
    const custDiscs: any[] = [...(dRes.data || []), ...(cdRes.data || [])];

    const hawkerIds = Array.from(new Set(subs.map((s: any) => Number(s.hawker_id)).filter(Boolean)));
    const { data: hawkers, error: hawkerErr } = hawkerIds.length
      ? await supabase.from('hawker').select('hawker_id, name').in('hawker_id', hawkerIds)
      : { data: [], error: null };
    if (hawkerErr) throw new Error(`Could not read hawkers: ${hawkerErr.message}`);

    // Map permanent publication discontinues
    const pubDisMap = new Map<number, any>();
    const todayIsoNow = new Date().toISOString().split('T')[0];
    (pdRes.data || []).forEach((pd: any) => {
      const pid = Number(pd.publica_id || pd.Publica_id);
      const isPerm = (pd.dis_type || pd.Dis_Type || '').toUpperCase().startsWith('P');
      const toIso = parseDateToIso(pd.to_date || pd.ToDate || pd.todate || pd.oc_date);

      // If toIso exists and has already passed in the past, the suspension is EXPIRED (not currently discontinued)
      const isExpired = toIso && toIso < todayIsoNow;

      if (pid && isPerm && !isExpired) {
        pubDisMap.set(pid, pd);
      }
    });

    const todayIso = new Date().toISOString().split('T')[0];

    const enriched = subs.map(s => {
      const pId = s.publica_id || s.publication_id || s.Publica_id;
      const hId = s.hawker_id || s.Hawker_id;
      const pub = pubs.find(p => (p.publica_id || p.publication_id) === pId);
      const hw = (hawkers || []).find((h: any) => h.hawker_id === hId);
      const sDateIso = parseDateToIso(s.s_date || s.S_Date);

      // Check explicit close date in subscription
      const rawCDate = s.c_date || s.C_Date;
      const hasCloseDate = rawCDate && String(rawCDate).trim().length > 0 && String(rawCDate).trim() !== 'null' && String(rawCDate).trim() !== '-';

      // Check if matching permanent or temporary discontinue exists
      // Authentic rule: A discontinue record must match this publication AND must belong to this subscription
      // (Older discontinue stops from prior subscriptions MUST NOT affect a re-started subscription)
      const matchingDisc = custDiscs.find(d => {
        const dPub = d.publica_id !== undefined ? d.publica_id : d.Publica_id;
        if (dPub !== pId && dPub !== 0 && dPub !== null && dPub !== undefined) return false;

        // A stop entry's sno is the old software's subscription number = this row's line_no.
        // When both are known, the stop belongs to exactly that line and nothing else.
        const dSno = d.sno ?? d.SNo;
        const lineNo = s.line_no ?? s.Line_No;
        if (dSno != null && dSno !== '' && lineNo != null && lineNo !== '') return Number(dSno) === Number(lineNo);

        // If discontinue specifies s_date, match exact subscription start date
        const dSDateIso = parseDateToIso(d.s_date || d.S_Date);
        if (dSDateIso && sDateIso && dSDateIso === sDateIso) return true;

        // Re-subscription scope: a line that starts on or after the stop date (e.g. the hawker changed the same day)
        // is a new subscription that this stop does not cover
        const dFromIso = parseDateToIso(d.temp_from || d.Temp_From);
        if (dFromIso && sDateIso && sDateIso >= dFromIso) return false;

        return true;
      });

      let is_active = !hasCloseDate;
      let hold_info = null;
      let effectiveCloseDate = hasCloseDate ? String(rawCDate).trim() : null;

      if (matchingDisc) {
        const isPerm = (matchingDisc.temp_perma || matchingDisc.Temp_Perma || '').toUpperCase().startsWith('P');
        const tFrom = matchingDisc.temp_from || matchingDisc.Temp_From;
        const tTo = matchingDisc.temp_to || matchingDisc.Temp_To;

        if (isPerm) {
          is_active = false;
          if (!effectiveCloseDate && tFrom) {
            effectiveCloseDate = tFrom;
          }
        } else if (tFrom && tTo) {
          const tFromIso = parseDateToIso(tFrom) || tFrom;
          const tToIso = parseDateToIso(tTo) || tTo;
          const isOnHold = todayIso >= tFromIso && todayIso <= tToIso;
          hold_info = {
            is_on_hold: isOnHold,
            from: tFrom,
            to: tTo,
            type: 'Temporary Vacation Hold'
          };
        }
      }

      // Check if publication is globally discontinued (publicationdis)
      const matchingPubDis = pubDisMap.get(Number(pId));
      if (matchingPubDis) {
        is_active = false;
        if (!effectiveCloseDate) {
          effectiveCloseDate = matchingPubDis.entry_date || matchingPubDis.Entry_Date || 'Discontinued';
        }
      }

      return {
        ...s,
        sno: s.sno || s.SNo,
        customer_id: cid,
        publica_id: pId,
        publication_name: pub ? (pub.public_name || pub.name) : (s.publication_name || `Publication #${pId}`),
        hawker_id: hId,
        hawker_name: hw ? hw.name : (s.hawker_name || `Hawker #${hId}`),
        qty: Number(s.qty || s.Qty || 1),
        circulation: s.circulation || s.Circulation || 'Morning',
        from_day: s.from_day || s.From_Day || '1-7',
        s_date: s.s_date || s.S_Date || '',
        c_date: effectiveCloseDate,
        dis: Number(s.dis ?? s.discount_percent ?? s.Dis ?? 0),
        dely: Number(s.dely ?? s.delivery_charge ?? s.Dely ?? 0),
        is_active,
        hold_info
      };
    });

    const finalSubs = activeOnly ? enriched.filter(s => s.is_active) : enriched;

    return NextResponse.json({
      source: 'authentic_database',
      subscriptions: finalSubs,
      all_subscriptions: enriched,
      total: enriched.length,
      active_count: enriched.filter(s => s.is_active).length,
      discontinued_count: enriched.filter(s => !s.is_active).length
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// A permanent stop entry for a closed line, as the old software writes one (discontinue20262027):
// SNo = the line's line_no, its paper, Temp_From = Temp_To = the close date. Skipped if that stop is already there.
async function addStopEntry(customerId: number, sub: any, closeDate: string) {
  const paper = Number(sub.publica_id) || 0;
  const lineNo = sub.line_no != null && sub.line_no !== '' ? Number(sub.line_no) : null;
  const { data: have, error: haveError } = await supabase
    .from('discontinue')
    .select('discontinue_id, sno, temp_perma, temp_from')
    .eq('customer_id', customerId)
    .eq('publica_id', paper);
  if (haveError) throw haveError;
  const same = (have || []).some((d: any) => String(d.temp_perma || '').toUpperCase().startsWith('P')
    && parseDateToIso(d.temp_from) === closeDate && (lineNo === null || Number(d.sno) === lineNo));
  if (same) return;

  let stopNo = lineNo;
  if (stopNo === null) {
    const { count, error: countError } = await supabase.from('discontinue').select('*', { count: 'exact', head: true }).eq('customer_id', customerId);
    if (countError) throw countError;
    stopNo = (count || 0) + 1;
  }
  const record: any = {
    sno: stopNo,
    entry_date: new Date().toISOString().split('T')[0],
    customer_id: customerId,
    publica_id: paper,
    temp_perma: 'Permanent',
    temp_from: closeDate,
    temp_to: closeDate,
    financial_year: fyLabel(),
    s_date: parseDateToIso(sub.s_date) || null,
    c_date: closeDate
  };
  // Numbers come from the database; two people saving at once simply try the next one
  for (let attempt = 0; ; attempt++) {
    const { data: last, error: lastError } = await supabase.from('discontinue').select('discontinue_id').order('discontinue_id', { ascending: false }).limit(1);
    if (lastError) throw lastError;
    record.discontinue_id = Number(last?.[0]?.discontinue_id || 0) + 1;
    const { error } = await supabase.from('discontinue').insert([record]);
    if (!error) return;
    if (error.code !== '23505' || attempt >= 4) throw new Error(`Paper closed, but its stop entry was not saved: ${error.message}`);
  }
}

// Add or Update Subscription in Supabase
export async function POST(request: NextRequest) {
  // The staff app's अखबार चालू comes here too: its users need the start/stop permission it checks itself
  // (can_mark_discontinue), not Customer Master's
  const fromStaffApp = request.headers.get('x-staff-app') === 'start';
  const refused = await refuseWithout(request, fromStaffApp ? 'can_mark_discontinue' : 'can_access_master');
  if (refused) return refused;
  try {
    const body = await request.json();
    const { action, customer_id, publica_id, c_date, sno } = body;

    // Handle Discontinue Action
    if (action === 'discontinue' && customer_id && publica_id) {
      const closeDate = c_date || new Date().toISOString().split('T')[0];

      // Close only the chosen row: older stopped rows of the same paper keep their own c_date
      const match = sno ? { customer_id, sno } : { customer_id, publica_id };
      const { error: closeError } = await supabase
        .from('customer_detail')
        .update({ c_date: closeDate })
        .match(match);

      if (closeError) throw closeError;

      // The old software also writes a permanent stop entry when a paper is closed (SNo = the line's own number),
      // so its discontinue reports and an export back to it stay complete
      const { data: closed, error: readError } = await supabase
        .from('customer_detail')
        .select('sno, line_no, publica_id, s_date')
        .match(match);
      if (readError) throw readError;
      for (const sub of closed || []) await addStopEntry(Number(customer_id), sub, closeDate);

      return NextResponse.json({
        success: true,
        message: `Subscription for Publication #${publica_id} discontinued as of ${closeDate}`,
        c_date: closeDate
      });
    }

    // Change a running paper in place (qty, discount, delivery, circulation, days), as the old
    // software's grid edit does. Its start date and history stay as they are.
    if (action === 'update' && Number(customer_id) && Number(sno)) {
      const changes: Record<string, any> = {};
      if (body.qty !== undefined) {
        const qty = Number(body.qty);
        if (!(qty >= 1)) return NextResponse.json({ error: 'Qty must be at least 1.' }, { status: 400 });
        changes.qty = qty;
      }
      if (body.dis !== undefined) {
        const dis = Number(body.dis);
        if (!(dis >= 0 && dis <= 100)) return NextResponse.json({ error: 'Discount must be between 0 and 100.' }, { status: 400 });
        changes.dis = dis;
      }
      if (body.dely !== undefined) {
        const dely = Number(body.dely);
        if (!(dely >= 0)) return NextResponse.json({ error: 'Delivery charge cannot be negative.' }, { status: 400 });
        changes.dely = dely;
      }
      if (body.circulation) changes.circulation = String(body.circulation);
      if (body.from_day) changes.from_day = String(body.from_day).trim();
      if (Object.keys(changes).length === 0) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });

      const { data, error } = await supabase
        .from('customer_detail')
        .update(changes)
        .match({ customer_id: Number(customer_id), sno: Number(sno) })
        .select();
      if (error) throw error;
      if (!data?.length) return NextResponse.json({ error: 'This paper was not found for the customer.' }, { status: 404 });
      return NextResponse.json({ success: true, subscription: data[0] });
    }

    // Default Insert
    if (!Number(customer_id) || !Number(publica_id) || !Number(body.hawker_id) || !body.s_date) {
      return NextResponse.json({ error: 'customer_id, publica_id, hawker_id and s_date are required' }, { status: 400 });
    }

    // sno is omitted so Supabase generates it. line_no is the customer's next subscription number, as
    // the old software numbers them (1, 2, 3... per customer); bill lines carry it.
    const { data: numbers, error: numberError } = await supabase
      .from('customer_detail')
      .select('line_no')
      .eq('customer_id', Number(customer_id))
      .order('line_no', { ascending: false, nullsFirst: false })
      .limit(1);
    if (numberError) throw numberError;
    const lineNo = (Number(numbers?.[0]?.line_no) || 0) + 1;
    const { data, error } = await supabase
      .from('customer_detail')
      .insert([{
        line_no: lineNo,
        customer_id: Number(customer_id),
        publica_id: Number(publica_id),
        hawker_id: Number(body.hawker_id),
        qty: Number(body.qty) || 1,
        circulation: body.circulation || 'Morning',
        s_date: body.s_date,
        c_date: c_date || null,
        from_day: body.from_day || '1-7',
        dis: Number(body.dis) || 0,
        dely: Number(body.dely) || 0
      }])
      .select();

    if (error) throw error;
    return NextResponse.json({ success: true, subscription: data?.[0] });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_access_master');
  if (refused) return refused;
  try {
    const { searchParams } = new URL(request.url);
    const customerIdStr = searchParams.get('customer_id');
    const snoStr = searchParams.get('sno');
    const publicaIdStr = searchParams.get('publica_id');

    if (!customerIdStr) {
      return NextResponse.json({ error: 'customer_id is required' }, { status: 400 });
    }

    const cid = parseInt(customerIdStr, 10);
    const sno = snoStr ? parseInt(snoStr, 10) : undefined;
    const pubId = publicaIdStr ? parseInt(publicaIdStr, 10) : undefined;

    if (!sno && !pubId) {
      return NextResponse.json({ error: 'sno or publica_id is required' }, { status: 400 });
    }

    const { error } = await supabase
      .from('customer_detail')
      .delete()
      .match(sno ? { customer_id: cid, sno } : { customer_id: cid, publica_id: pubId });

    if (error) throw error;

    return NextResponse.json({ success: true, message: 'Subscription removed' });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
