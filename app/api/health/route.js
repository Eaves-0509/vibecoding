import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({ status: "ok", service: "vibeport", time: new Date().toISOString() });
}
