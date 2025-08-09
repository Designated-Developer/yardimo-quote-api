import fetch from 'node-fetch';
import sharp from 'sharp';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  try {
    const { address, rates, addons = [], parcel } = req.body || {};
    if (!address || !rates) return res.status(400).json({ error: 'Missing address or rates' });

    const geo = await geocodeNominatim(address);
    if (!geo) return res.status(404).json({ error: 'Address not found' });
    const { lat, lon } = geo;

    const zoom = 19, size = 512;
    const key = process.env.MAPTILER_KEY;
    let vegetationRatio = null, note = '';
    if (key) {
      try {
        const url = `https://api.maptiler.com/maps/hybrid/static/${lon},${lat},${zoom}/${size}x${size}.jpg?key=${key}`;
        const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
        vegetationRatio = await estimateVegetationRatio(buf);
        note = 'Vegetation estimated from satellite (MapTiler Hybrid).';
      } catch { note = 'Satellite analysis failed; using defaults.'; }
    } else {
      note = 'No MAPTILER_KEY provided; using defaults.';
    }

    const defaultLotSqft = 6500;
    const parcelAreaSqft = parcel ? approxGeojsonAreaSqft(parcel) : defaultLotSqft;
    const lawnRatio = vegetationRatio != null ? clamp(vegetationRatio, 0.15, 0.85) : 0.5;
    const lawn_sqft = Math.round(parcelAreaSqft * lawnRatio);
    const driveway_m = 12;

    const base = +rates.base_fee || 0;
    const lawnRate = +rates.lawn_rate || 0;
    const driveRate = +rates.drive_rate || 0;
    const addons_total = (addons || []).reduce((s,a)=> s + (a==='salting'?12 : a==='edging'?10 : 0), 0);

    const subtotal = round2(base + lawn_sqft*lawnRate + driveway_m*driveRate);
    const total = round2(subtotal + addons_total);
    const confidence = key && vegetationRatio != null ? 'medium' : 'low';

    res.status(200).json({
      input: { address, lat, lon, parcelProvided: !!parcel },
      parcel: { area_sqft: parcelAreaSqft },
      estimate: { lawn_sqft, driveway_m, confidence, note },
      price: { subtotal, addons: addons_total, total }
    });
  } catch (e) {
    res.status(500).json({ error: 'internal_error', details: String(e) });
  }
}

async function geocodeNominatim(address) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(address)}`;
  const resp = await fetch(url, { headers: { 'User-Agent': 'Yardimo-Uploadable/0.1' }});
  if (!resp.ok) return null;
  const arr = await resp.json();
  if (!arr?.length) return null;
  return { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon) };
}

async function estimateVegetationRatio(buffer) {
  const img = sharp(buffer).ensureAlpha().removeAlpha();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  let veg=0;
  for (let i=0;i<data.length;i+=channels){
    const r=data[i], g=data[i+1], b=data[i+2];
    const max=Math.max(r,g,b), min=Math.min(r,g,b);
    const sat = max===0?0:(max-min)/max;
    const val = max/255;
    if(g>r*1.1 && g>b*1.1 && sat>0.2 && val>0.2 && val<0.9) veg++;
  }
  return veg/(width*height);
}

function approxGeojsonAreaSqft(feature){
  try{
    const coords = feature?.geometry?.coordinates?.[0];
    if(!coords || coords.length<3) return 0;
    const lats = coords.map(c=>c[1]);
    const lat0 = lats.reduce((a,b)=>a+b,0)/lats.length;
    const mPerDegLat=111320, mPerDegLon=111320*Math.cos(lat0*Math.PI/180);
    const pts = coords.map(([lo,la])=>[lo*mPerDegLon, la*mPerDegLat]);
    let area=0;
    for(let i=0,j=pts.length-1;i<pts.length;j=i++) area += (pts[j][0]*pts[i][1]-pts[i][0]*pts[j][1]);
    return Math.abs(area)/2 * 10.7639;
  }catch{return 0;}
}

const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const round2=n=>Math.round(n*100)/100;
