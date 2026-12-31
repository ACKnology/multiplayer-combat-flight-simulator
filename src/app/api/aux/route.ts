import { NextRequest, NextResponse } from "next/server";
import {
  auxClaim, auxCreateSession, auxDeviceCommand, auxDeviceState,
  auxEndSession, auxHostDevice, auxHostSync, auxNewCode,
} from "@/lib/auxRelay";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Display auxiliar (celular/tablet/outro computador) da mesma sessão.
 * Pareamento sem login: código temporário de uso único + aprovação no
 * principal. Segredos vão no corpo (POST) e só o hash é gravado.
 *
 * ops: create-session | new-code | claim | host-sync | host-device |
 *      end-session | device-state | device-command
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as Record<string, any> | null;
  if (!body?.op) return NextResponse.json({ error: "op ausente" }, { status: 400 });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
    || req.headers.get("x-real-ip") || "desconhecido";
  try {
    let result: Record<string, unknown>;
    switch (body.op) {
      case "create-session":
        result = await auxCreateSession(String(body.callsign ?? ""));
        break;
      case "new-code":
        result = await auxNewCode(String(body.sessionId ?? ""), String(body.hostSecret ?? ""));
        break;
      case "claim":
        result = await auxClaim(body.code, body.name, body.kind, ip);
        break;
      case "host-sync":
        result = await auxHostSync(
          String(body.sessionId ?? ""), String(body.hostSecret ?? ""),
          body.state, String(body.callsign ?? ""),
        );
        break;
      case "host-device":
        result = await auxHostDevice(
          String(body.sessionId ?? ""), String(body.hostSecret ?? ""),
          String(body.deviceId ?? ""), String(body.action ?? ""), body.permissions,
        );
        break;
      case "end-session":
        result = await auxEndSession(String(body.sessionId ?? ""), String(body.hostSecret ?? ""));
        break;
      case "device-state":
        result = await auxDeviceState(String(body.deviceId ?? ""), String(body.deviceSecret ?? ""));
        break;
      case "device-command":
        result = await auxDeviceCommand(
          String(body.deviceId ?? ""), String(body.deviceSecret ?? ""), body.action, body.args,
        );
        break;
      default:
        return NextResponse.json({ error: `op desconhecida: ${body.op}` }, { status: 400 });
    }
    const status = "error" in result && result.error ? 403 : 200;
    return NextResponse.json(result, { status });
  } catch (e) {
    return NextResponse.json(
      { error: String(e instanceof Error ? e.message : e) },
      { status: 500 },
    );
  }
}
