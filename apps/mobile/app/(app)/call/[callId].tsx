import { useLocalSearchParams } from "expo-router";
import { CallScreen } from "@/features/calls/CallScreen";

/** A call over every screen (ADR 0297): it rings, it is on, or it ended. A ringing call's push opens it here. */
export default function CallRoute() {
  const { callId } = useLocalSearchParams<{ callId: string }>();
  return <CallScreen callId={callId ?? ""} />;
}
