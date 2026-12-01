import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// India geographic bounding box
const INDIA_BOUNDS = {
  minLat: 6.5,
  maxLat: 37.5,
  minLon: 68.0,
  maxLon: 97.5,
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const openMeteoKey = Deno.env.get('OPEN_METEO_API_KEY') ?? '';

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse({ error: 'Server configuration error' }, 500);
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }

  // Verify caller JWT
  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: 'Invalid or expired session' }, 401);
  }

  // Parse and validate India coordinates
  let body: { lat?: unknown; lon?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < INDIA_BOUNDS.minLat ||
    lat > INDIA_BOUNDS.maxLat ||
    lon < INDIA_BOUNDS.minLon ||
    lon > INDIA_BOUNDS.maxLon
  ) {
    return jsonResponse(
      { error: 'Coordinates must be within India (lat 6.5–37.5°N, lon 68.0–97.5°E).' },
      400
    );
  }

  // Rate limit: 20 requests per user per minute via SECURITY DEFINER RPC
  const adminClient = createClient(supabaseUrl, serviceRoleKey);
  const { data: allowed, error: rlErr } = await adminClient.rpc('check_rate_limit', {
    p_user_id: userData.user.id,
    p_action: 'weather_proxy',
    p_max_count: 20,
    p_window_seconds: 60,
  });

  if (rlErr) {
    return jsonResponse({ error: 'Unable to verify rate limit' }, 500);
  }
  if (!allowed) {
    return jsonResponse(
      { error: 'Too many forecast requests. Please wait a minute and try again.' },
      429
    );
  }

  // Fetch 7-day precipitation from Open-Meteo using server-side secret if configured
  const baseUrl = openMeteoKey
    ? 'https://customer-api.open-meteo.com/v1/forecast'
    : 'https://api.open-meteo.com/v1/forecast';
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    daily: 'precipitation_sum',
    timezone: 'auto',
    forecast_days: '7',
  });
  if (openMeteoKey) {
    params.set('apikey', openMeteoKey);
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${baseUrl}?${params.toString()}`);
  } catch {
    return jsonResponse({ error: 'Unable to reach forecast service' }, 502);
  }

  if (!upstreamRes.ok) {
    return jsonResponse({ error: 'Forecast service returned an error' }, 502);
  }

  const upstreamJson = await upstreamRes.json();
  const rawPrecip: unknown[] = upstreamJson?.daily?.precipitation_sum ?? [];
  const rawDates: unknown[] = upstreamJson?.daily?.time ?? [];

  const daily_rain_mm = rawPrecip.slice(0, 7).map((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
  });
  while (daily_rain_mm.length < 7) daily_rain_mm.push(0);

  const dates = rawDates.slice(0, 7).map((d) => String(d));

  return jsonResponse({ daily_rain_mm, dates }, 200);
});
