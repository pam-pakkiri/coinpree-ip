import { exportCsv } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const source = searchParams.get("source") ?? undefined;
  const timeframe = searchParams.get("timeframe") ?? undefined;
  const signalType = searchParams.get("signalType") ?? undefined;
  const minScore = searchParams.get("minScore") ? Number(searchParams.get("minScore")) : undefined;

  const csv = exportCsv({ source, timeframe, signalType, minScore });

  const filename = [
    "signals",
    source,
    timeframe,
    signalType,
    minScore != null ? `score${minScore}+` : undefined,
    new Date().toISOString().slice(0, 10),
  ]
    .filter(Boolean)
    .join("_") + ".csv";

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
