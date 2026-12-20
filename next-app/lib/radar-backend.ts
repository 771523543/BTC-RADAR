const SUPABASE_URL = "https://oyygupqjveetblbcofki.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_cMkOS8MGmmJgjDIL2EOyWQ_s72ptBka";

async function readTable<T>(table: string, query: string): Promise<T[]> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Supabase read failed (${table}): ${response.status}`);
  return response.json() as Promise<T[]>;
}

export async function loadRadarSnapshot() {
  const [signals, wallets, providers] = await Promise.all([
    readTable<any>("radar_signals", "select=*&order=signal_at.desc&limit=100"),
    readTable<any>("radar_wallets", "select=*&is_verified=eq.true&order=updated_at.desc&limit=500"),
    readTable<any>("radar_provider_health", "select=*&provider=eq.wallet-indexer&order=chain.asc"),
  ]);
  return { signals, wallets, providers };
}
