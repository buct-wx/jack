const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

exports.handler = async function() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return { statusCode: 500, body: '{}' };
  }

  try {
    const res = await fetch(SUPABASE_URL + '/rest/v1/articles?select=id,name,excerpt,cover_url,updated_at&is_published=eq.true&order=updated_at.desc', {
      headers: {
        'apikey': SUPABASE_SERVICE_ROLE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY
      }
    });
    if (!res.ok) {
      console.error('public-articles Supabase error:', res.status, await res.text());
      return { statusCode: 500, body: '[]' };
    }
    const data = await res.json();
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60, s-maxage=120',
      },
      body: JSON.stringify(data || []),
    };
  } catch (e) {
    console.error('public-articles error:', e);
    return { statusCode: 500, body: '[]' };
  }
};
