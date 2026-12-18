import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { config } from './config';
import { getSupabaseAdmin, isSupabaseConfigured } from './lib/supabase';
import { adminRouter } from './routes/admin';
import { storefrontRouter } from './routes/storefront';
import { OrderRecord } from './services/orderFulfillment';
import { maskPhone } from './services/termii';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const app = express();

app.use(cors());
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

app.get('/', (_req, res) => {
  res.json({
    ok: true,
    service: 'sheath-api',
    database: 'supabase',
    auth: 'supabase',
    supabaseConfigured: isSupabaseConfigured(),
    health: '/api/health',
  });
});

app.use('/api', storefrontRouter);
app.use('/api/admin', adminRouter);

// Standalone tokenized SMS tracking view (no app install or manual ID entry needed)
const TRACKER_GLASS_CSS = `
  :root{color-scheme:light}
  *{box-sizing:border-box}
  body{
    margin:0;
    min-height:100vh;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
    color:#111822;
    padding:24px 18px 40px;
    display:flex;
    justify-content:center;
    align-items:flex-start;
    background:
      radial-gradient(at 12% 10%, rgba(196,139,92,0.36) 0%, transparent 48%),
      radial-gradient(at 88% 16%, rgba(27,38,59,0.28) 0%, transparent 50%),
      radial-gradient(at 18% 72%, rgba(181,131,141,0.26) 0%, transparent 48%),
      radial-gradient(at 84% 86%, rgba(37,99,68,0.18) 0%, transparent 46%),
      linear-gradient(160deg,#EAEBEF 0%,#DFE2EB 55%,#EAE4DD 100%);
  }
  .wrap{width:100%;max-width:420px;position:relative;z-index:1}
  .glass{
    position:relative;
    isolation:isolate;
    background:rgba(255,255,255,0.56);
    backdrop-filter:blur(20px) saturate(165%);
    -webkit-backdrop-filter:blur(20px) saturate(165%);
    border-radius:26px;
    padding:22px;
    margin-top:14px;
    box-shadow:
      0 14px 34px rgba(15,22,34,0.12),
      inset 0 1px 0 rgba(255,255,255,0.85),
      inset 0 -1px 0 rgba(17,24,34,0.06);
    transition:transform .35s cubic-bezier(.16,1,.3,1),box-shadow .35s ease,background .35s ease;
  }
  .glass::before{
    content:"";
    position:absolute;
    inset:0;
    border-radius:inherit;
    padding:1px;
    background:linear-gradient(135deg,rgba(255,255,255,0.88),rgba(255,255,255,0.08) 40%,rgba(255,255,255,0.02) 62%,rgba(255,255,255,0.34));
    -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
    -webkit-mask-composite:xor;
    mask-composite:exclude;
    pointer-events:none;
    z-index:2;
  }
  .glass::after{
    content:"";
    position:absolute;
    inset:0;
    border-radius:inherit;
    pointer-events:none;
    opacity:0.04;
    mix-blend-mode:overlay;
    z-index:1;
    background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
  }
  .glass:hover,:root[data-state="hover"] .glass{
    transform:translateY(-2px);
    background:rgba(255,255,255,0.68);
    box-shadow:0 20px 42px rgba(15,22,34,0.16),inset 0 1px 0 rgba(255,255,255,0.94);
  }
  .pill{
    position:relative;
    isolation:isolate;
    overflow:hidden;
    display:inline-flex;
    align-items:center;
    gap:8px;
    background:rgba(16,22,32,0.78);
    backdrop-filter:blur(14px) saturate(180%);
    -webkit-backdrop-filter:blur(14px) saturate(180%);
    color:#fff;
    padding:8px 16px;
    border-radius:999px;
    border:1px solid rgba(255,255,255,0.22);
    font-size:11px;
    font-weight:700;
    letter-spacing:.08em;
    box-shadow:0 10px 24px rgba(10,15,24,0.22),inset 0 1px 0 rgba(255,255,255,0.28);
  }
  .pill-dot{width:7px;height:7px;border-radius:999px;background:#C48B5C;display:inline-block}
  .pill .sweep{
    position:absolute;inset:0;pointer-events:none;border-radius:inherit;overflow:hidden;
  }
  .pill .sweep::before{
    content:"";position:absolute;top:-20%;left:-60%;width:45%;height:140%;
    background:linear-gradient(105deg,transparent,rgba(255,255,255,0.28),transparent);
    transform:skewX(-15deg);
    animation:sweep 5s ease-in-out infinite;
  }
  .liquid-hero{filter:url(#liquid-glass)}
  @keyframes sweep{0%,100%{left:-60%}50%{left:115%}}
  .muted{color:#414C5C;font-size:13px;font-weight:500}
  .row{display:flex;justify-content:space-between;align-items:center;margin:10px 0}
  .step{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid rgba(20,27,36,0.08)}
  .step:last-child{border-bottom:none}
  .dot{width:12px;height:12px;border-radius:999px;background:rgba(20,27,36,0.18);flex-shrink:0}
  .dot.on{background:#C48B5C;box-shadow:0 0 0 4px rgba(196,139,92,.24)}
  .badge{background:rgba(196,139,92,0.16);border:1px solid rgba(196,139,92,0.32);color:#7A4B22;padding:9px 12px;border-radius:14px;font-size:12px;font-weight:600;margin-top:12px}
  .btn{
    display:block;text-align:center;margin-top:16px;
    background:rgba(16,22,32,0.86);
    backdrop-filter:blur(14px) saturate(170%);
    -webkit-backdrop-filter:blur(14px) saturate(170%);
    color:#fff;text-decoration:none;padding:15px;border-radius:999px;font-weight:700;font-size:14px;
    border:1px solid rgba(255,255,255,0.22);
    box-shadow:0 12px 26px rgba(10,15,24,0.24),inset 0 1px 0 rgba(255,255,255,0.28);
    transition:transform .25s ease,background .25s ease;
  }
  .btn:hover{transform:translateY(-2px);background:rgba(16,22,32,0.94)}
  @media (prefers-reduced-transparency:reduce){
    .glass,.pill,.btn{backdrop-filter:none;-webkit-backdrop-filter:none}
    .glass{background:#F7F7F5;border:1px solid #D8D8D2}
    .glass::after{display:none}
    .pill,.btn{background:#141B24}
  }
  @media (prefers-reduced-motion:reduce){
    .glass,.btn,.pill .sweep::before{transition:none;animation:none}
    .pill .sweep{display:none}
    .liquid-hero{filter:none}
  }
  @supports not (backdrop-filter:blur(1px)){
    .glass{background:rgba(250,250,248,0.92)}
    .pill,.btn{background:rgba(20,27,36,0.92)}
  }
`;

const TRACKER_FREEZE_SCRIPT = `
  <script>
    (function(){
      var p = new URLSearchParams(location.search);
      var state = p.get("state");
      if (state) document.documentElement.dataset.state = state;
      var t = p.get("t");
      if (t !== null) {
        if (document.getAnimations) {
          document.getAnimations().forEach(function(a){ a.currentTime = parseFloat(t) * 1000; a.pause(); });
        }
        var svg = document.querySelector("svg");
        if (svg && svg.pauseAnimations) { svg.pauseAnimations(); svg.setCurrentTime(parseFloat(t)); }
      }
      window.__ready = true;
    })();
  </script>
`;

app.get('/t/:token', async (req, res, next) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data: orderData, error } = await supabase
      .from('orders')
      .select('*')
      .eq('tracking_token', req.params.token)
      .maybeSingle();

    if (error) throw new Error(error.message);
    const order = orderData as OrderRecord | null;

    if (!order) {
      res.status(404).send(`
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>Sheath • Tracking Unavailable</title>
        <style>${TRACKER_GLASS_CSS}</style>
        </head><body><div class="wrap"><span class="pill"><span class="pill-dot"></span>SHEATH DISCREET TRACKER</span><div class="glass"><h2 style="margin:0 0 8px">Tracking link expired</h2><p class="muted" style="margin:0">This tokenized order link could not be verified.</p></div></div>${TRACKER_FREEZE_SCRIPT}</body></html>
      `);
      return;
    }

    const steps = [
      { key: 'queued', label: 'Payment Verified & Queued', active: ['queued', 'assigned', 'dispatched', 'delivered'].includes(order.fulfillment_status) },
      { key: 'dispatched', label: 'Rider Dispatched (Plain Opaque Mailer)', active: ['dispatched', 'delivered'].includes(order.fulfillment_status) },
      { key: 'delivered', label: 'Delivered at Landmark', active: order.fulfillment_status === 'delivered' },
    ];

    const deepLink = `sheath://track/${order.tracking_token}`;

    res.send(`<!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1" />
      <title>Sheath • Order ${escapeHtml(order.order_code)}</title>
      <style>${TRACKER_GLASS_CSS}</style>
    </head>
    <body>
      <svg width="0" height="0" style="position:absolute;pointer-events:none">
        <filter id="liquid-glass">
          <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="3" result="noise">
            <animate attributeName="baseFrequency" dur="18s" values="0.008 0.012; 0.012 0.008; 0.008 0.012" repeatCount="indefinite" />
          </feTurbulence>
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="12" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
      <div class="wrap">
        <span class="pill liquid-hero"><span class="sweep"></span><span class="pill-dot"></span>SHEATH DISCREET TRACKER</span>
        <div class="glass">
          <div class="row">
            <div>
              <div class="muted">Order Reference</div>
              <h2 style="margin:2px 0 0">${escapeHtml(order.order_code)}</h2>
            </div>
            <div style="text-align:right">
              <div class="muted">Contact</div>
              <strong>${escapeHtml(maskPhone(order.customer_phone))}</strong>
            </div>
          </div>
          <div class="badge">Plain opaque mailer • Neutral label • Zero exterior branding</div>
        </div>
        <div class="glass">
          <div class="muted" style="margin-bottom:8px">Drop-off Landmark</div>
          <strong>${escapeHtml(order.landmark_name)}</strong>
          <div style="margin-top:14px">
            ${steps
              .map(
                (s) =>
                  `<div class="step"><span class="dot ${s.active ? 'on' : ''}"></span><span>${s.label}</span></div>`
              )
              .join('')}
          </div>
          <div class="row" style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(20,27,36,0.08)">
            <span class="muted">Settled Total</span>
            <strong>₦${order.total_ngn.toLocaleString()}</strong>
          </div>
        </div>
        <a class="btn" href="${deepLink}">Open in Sheath App</a>
      </div>
      ${TRACKER_FREEZE_SCRIPT}
    </body>
    </html>`);
  } catch (err) {
    next(err);
  }
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : 'Internal server error';
  const status = message.includes('not configured') ? 503 : 500;
  res.status(status).json({ error: message });
});

app.listen(config.port, '0.0.0.0', () => {
  console.log(`Sheath API running on http://0.0.0.0:${config.port}`);
});
