const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders });
}

function getDimensions(ratio) {
  if (ratio === "9:16") return { width: 768, height: 1344 };
  if (ratio === "4:5") return { width: 896, height: 1120 };
  return { width: 1024, height: 1024 };
}

async function aiRespToDataUrl(resp) {
  if (resp && typeof resp.image === "string") {
    return `data:image/jpeg;base64,${resp.image}`;
  }
  const buf = resp instanceof ReadableStream
    ? await new Response(resp).arrayBuffer()
    : (resp instanceof ArrayBuffer ? resp : resp?.buffer || null);

  if (!buf) throw new Error("AI से खाली इमेज मिली।");
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:image/png;base64,${btoa(bin)}`;
}

async function runSingleImage(env, model, prompt, dims) {
  // FLUX.2 Klein models require multipart/form-data even for text-to-image
  if (model.includes("flux-2")) {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("width", String(dims.width));
    form.append("height", String(dims.height));

    const formRes = new Response(form);
    const resp = await env.AI.run(model, {
      multipart: {
        body: formRes.body,
        contentType: formRes.headers.get("content-type"),
      },
    });
    return aiRespToDataUrl(resp);
  }

  // FLUX.1 Schnell uses standard JSON
  const resp = await env.AI.run(model, {
    prompt,
    steps: 4,
  });
  return aiRespToDataUrl(resp);
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.AI) {
      return Response.json(
        { error: "Cloudflare Pages Settings → Functions → Bindings में Workers AI ('AI') जुड़ा नहीं है।" },
        { status: 500, headers: corsHeaders }
      );
    }

    const body = await request.json();
    const {
      prompt,
      prompts,
      model = "@cf/black-forest-labs/flux-2-klein-4b",
      ratio = "1:1",
    } = body;

    const list = Array.isArray(prompts) && prompts.length ? prompts : [prompt];
    if (!list[0]) {
      return Response.json({ error: "Prompt खाली है।" }, { status: 400, headers: corsHeaders });
    }

    const dims = getDimensions(ratio);
    const images = [];

    for (const p of list) {
      try {
        images.push(await runSingleImage(env, model, p, dims));
      } catch (err) {
        // Fallback to FLUX.1 Schnell if FLUX.2 fails
        if (model.includes("flux-2")) {
          images.push(await runSingleImage(env, "@cf/black-forest-labs/flux-1-schnell", p, dims));
        } else {
          throw err;
        }
      }
    }

    return Response.json({ images }, { headers: corsHeaders });
  } catch (err) {
    return Response.json(
      { error: err.message || "Cloudflare Workers AI Error" },
      { status: 500, headers: corsHeaders }
    );
  }
}
