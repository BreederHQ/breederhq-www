// /better-every-day.json: the numbers behind the "Better Every Day" pop-up, so the
// product app's demo banner can show the same figures as the marketing site.
//
// Emitted at build time (static output) from src/lib/betterEveryDay.ts, which reads
// src/data/improvement-counts.json. Counts only: `latest` stays as an empty array
// because the app expects the field. This endpoint is the ONLY thing that produces this
// URL: no file under public/ may claim the path, or it would shadow the generated data.
import type { APIRoute } from 'astro';
import { bedStats, monthlySeries } from '../lib/betterEveryDay';

export const GET: APIRoute = () => {
  const body = {
    total: bedStats.total,
    thisMonth: bedStats.thisMonth,
    monthLabel: bedStats.monthLabel,
    polish: bedStats.polish,
    series: monthlySeries,
    latest: [],
  };
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
