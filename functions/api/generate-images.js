function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function detectMimeFromBase64(b64) {
  if (b64.startsWith('/9j/')) return 'image/jpeg';
  if (b64.startsWith('UklGR')) return 'image/webp';
  return 'image/png';
}

async function normalizeAiOutput(result) {
  if (!result) throw new Error('Empty response from Workers AI');

  if (typeof result === 'object' && typeof result.image === 'string' && result.image.length > 0) {
    const clean = result.image.replace(/^data:image\/\w+;base64,/, '');
    const mime = detectMimeFromBase64(clean);
    return `data:${mime};base64,${clean}`;
  }

  if (result instanceof ReadableStream) {
    const buffer = await new Response(result).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const b64 = uint8ToBase64(bytes);
    const mime = detectMimeFromBase64(b64);
    return `data:${mime};base64,${b64}`;
  }

  if (result instanceof ArrayBuffer || ArrayBuffer.isView(result)) {
    const bytes = result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(result.buffer);
    const b64 = uint8ToBase64(bytes);
    const mime = detectMimeFromBase64(b64);
    return `data:${mime};base64,${b64}`;
  }

  throw new Error('Unsupported Workers AI image output format');
}

function getDimensions(ratio) {
  if (ratio === '9:16') return { width: 768, height: 1344 };
  if (ratio === '4:5') return { width: 896, height: 1152 };
  return { width: 1024, height: 1024 };
}

function buildModelInput(model, prompt, ratio) {
  const { width, height } = getDimensions(ratio);

  if (model === '@cf/black-forest-labs/flux-1-schnell') {
    return { prompt, steps: 6 };
  }
  if (model === '@cf/leonardo/lucid-origin') {
    return { prompt, width, height, num_steps: 24, guidance: 5.5 };
  }
  if (model === '@cf/bytedance/stable-diffusion-xl-lightning') {
    return { prompt, width, height, num_steps: 4 };
  }
  return { prompt, width, height, num_steps: 20 };
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;

    if (!env.AI) {
      return Response.json(
        { error: 'Workers AI binding (env.AI) सेट नहीं है। Cloudflare Settings में AI binding जोड़ें।' },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const count = Math.min(5, Math.max(1, Number(body.count) || 3));
    const model = body.model || '@cf/leonardo/lucid-origin';
    const ratio = body.ratio || '1:1';
    const basePrompt = (body.prompt || 'Luxury modern hotel room, warm lighting, realistic commercial photography').trim();

    const angleTweaks = [
      'wide angle view, warm golden hour lighting',
      'cozy close-up hospitality aesthetic, soft ambient glow',
      'modern clean architectural angle, crisp natural daylight',
      'inviting evening atmosphere, soft bokeh interior lights',
      'luxury boutique lifestyle perspective, ultra sharp focus'
    ];

    const prompts = Array.from({ length: count }, (_, i) => {
      const p = Array.isArray(body.prompts) && body.prompts[i] ? body.prompts[i] : basePrompt;
      return `${p}, ${angleTweaks[i % angleTweaks.length]}`;
    });

    const settled = await Promise.allSettled(
      prompts.map(async (p) => {
        const input = buildModelInput(model, p, ratio);
        const res = await env.AI.run(model, input);
        return normalizeAiOutput(res);
      })
    );

    const images = [];
    const warnings = [];
    settled.forEach((item, idx) => {
      if (item.status === 'fulfilled') images.push(item.value);
      else warnings.push(`Image #${idx + 1}: ${item.reason?.message || 'failed'}`);
    });

    if (images.length === 0) {
      return Response.json(
        { error: warnings[0] || 'AI इमेज जनरेट नहीं हो सकी।', warnings },
        { status: 500 }
      );
    }

    return Response.json({ images, warnings });
  } catch (err) {
    return Response.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}
