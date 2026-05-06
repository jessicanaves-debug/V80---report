import { NextRequest, NextResponse } from "next/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import {
  ANALYST_SYSTEM_PROMPT,
  buildUserPrompt,
} from "@/lib/chart-analyst-prompt";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

type ChartType = "agressores" | "heatmap" | "metricas";

const MODEL_ID = "gemini-2.5-flash";

export async function POST(request: NextRequest) {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json({ success: false, error: "GEMINI_API_KEY não configurada. Adicione em Settings → Environment Variables na Vercel e faça redeploy." }, { status: 503 });
    }

    // Detecta se veio JSON (textPrompt) ou FormData (imagem)
    const contentType = request.headers.get("content-type") || "";
    let textPrompt: string | null = null;
    let file: File | null = null;
    let chartType: ChartType = "agressores";

    if (contentType.includes("application/json")) {
      // Modo texto — análise de métricas sem imagem
      const body = await request.json();
      textPrompt = body.textPrompt as string;
      chartType = (body.chartType as ChartType) || "metricas";
    } else {
      // Modo imagem
      const formData = await request.formData();
      file = formData.get("image") as File | null;
      chartType = (formData.get("chartType") as string) as ChartType;
    }

    // Valida
    if (!textPrompt && !file) {
      return NextResponse.json({ success: false, error: "Nenhum dado fornecido." }, { status: 400 });
    }

    const model = genAI.getGenerativeModel({
      model: MODEL_ID,
      systemInstruction: ANALYST_SYSTEM_PROMPT,
      generationConfig: { temperature: 0.7, responseMimeType: "application/json" },
    });

    let result;
    try {
      if (textPrompt) {
        // Análise só com texto (métricas numéricas)
        result = await model.generateContent([{ text: textPrompt }]);
      } else if (file) {
        const buffer = await file.arrayBuffer();
        const base64 = Buffer.from(buffer).toString("base64");
        const rawType = file.type || "image/png";
        const mimeType = ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(rawType) ? rawType : "image/png";
        result = await model.generateContent([
          { inlineData: { mimeType, data: base64 } },
          { text: buildUserPrompt(chartType as "agressores" | "heatmap") },
        ]);
      } else {
        return NextResponse.json({ success: false, error: "Nenhum dado válido." }, { status: 400 });
      }
    } catch (apiError) {
      const apiMsg = apiError instanceof Error ? apiError.message : String(apiError);
      if (apiMsg.includes("API_KEY_INVALID") || apiMsg.includes("API key not valid")) {
        return NextResponse.json({ success: false, error: "Chave da API do Gemini inválida. Confira em Settings → Environment Variables." }, { status: 401 });
      }
      if (apiMsg.includes("429") || apiMsg.includes("RESOURCE_EXHAUSTED")) {
        return NextResponse.json({ success: false, error: "Limite gratuito do Gemini atingido (15 req/min). Aguarde 1 minuto." }, { status: 429 });
      }
      if (apiMsg.includes("not found") || apiMsg.includes("NOT_FOUND")) {
        return NextResponse.json({ success: false, error: `Modelo ${MODEL_ID} não disponível. Gere nova chave em aistudio.google.com/apikey.` }, { status: 404 });
      }
      return NextResponse.json({ success: false, error: `Erro ao chamar a IA: ${apiMsg}` }, { status: 502 });
    }

    const rawText = result.response.text();
    const cleaned = rawText.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();

    let parsed: { exemplo1: string; exemplo2: string };
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return NextResponse.json({ success: false, error: "A IA retornou formato inesperado. Tente novamente.", rawResponse: rawText.slice(0, 500) }, { status: 502 });
    }

    if (!parsed.exemplo1 || !parsed.exemplo2) {
      return NextResponse.json({ success: false, error: "A IA não gerou as duas opções. Tente novamente.", rawResponse: rawText.slice(0, 500) }, { status: 502 });
    }

    return NextResponse.json({ success: true, data: parsed });
  } catch (error) {
    console.error("analyze-chart error:", error);
    const msg = error instanceof Error ? error.message : "Erro desconhecido.";
    return NextResponse.json({ success: false, error: `Erro inesperado: ${msg}` }, { status: 500 });
  }
}
