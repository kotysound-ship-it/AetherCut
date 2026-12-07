import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { configured, startDeviceLogin, waitDeviceLogin, type Auth, type DeviceCode } from "../google";
import { C } from "../theme";

/** 구글 로그인: 코드를 보여 주고 → [코드 복사하고 구글 열기] → 구글 화면에 붙여 넣고 허용 */
export function Login({ onDone }: { onDone: (a: Auth) => void }) {
  const [dc, setDc] = useState<DeviceCode | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const stop = useRef(false);
  useEffect(() => () => void (stop.current = true), []);

  const start = async () => {
    setErr("");
    setCopied(false);
    stop.current = false;
    try {
      const code = await startDeviceLogin();
      setDc(code);
      const auth = await waitDeviceLogin(code, () => stop.current);
      if (auth) onDone(auth);
    } catch (e) {
      setErr((e as Error).message);
      setDc(null);
    }
  };
  const open = async () => {
    if (!dc) return;
    await Clipboard.setStringAsync(dc.userCode);
    setCopied(true);
    await WebBrowser.openBrowserAsync(dc.url);
  };

  return (
    <View style={s.wrap}>
      <View style={s.logo}>
        <Text style={s.logoMark}>▶</Text>
      </View>
      <Text style={s.title}>AetherCut</Text>
      <Text style={s.sub}>Mac에서 쓰는 구글 계정으로 로그인하면{"\n"}프로젝트 진행 상황과 완성 영상을 여기서 볼 수 있어요.</Text>
      {!configured() ? <Text style={s.err}>이 버전에는 구글 로그인 설정이 아직 없어요.</Text> : null}
      {dc ? (
        <View style={s.card}>
          <Text style={s.step}>1. 아래 코드를 복사하고 구글 화면을 열어요</Text>
          <Text selectable style={s.code}>
            {dc.userCode}
          </Text>
          <Pressable style={s.btn} onPress={() => void open()}>
            <Text style={s.btnText}>{copied ? "구글 화면 다시 열기" : "코드 복사하고 구글 열기"}</Text>
          </Pressable>
          <Text style={s.step}>2. 구글 화면에 코드를 붙여 넣고 → 계정 선택 → Google Drive 칸 체크 → [계속]</Text>
          <Text style={s.step}>3. 다 하고 이 앱으로 돌아오면 자동으로 넘어가요</Text>
          <View style={s.row}>
            <ActivityIndicator color={C.accent} />
            <Text style={s.dim}> 구글에서 허용하기를 기다리는 중…</Text>
          </View>
          <Pressable onPress={() => { stop.current = true; setDc(null); }}>
            <Text style={s.link}>취소</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable style={[s.btn, !configured() && { opacity: 0.4 }]} disabled={!configured()} onPress={() => void start()}>
          <Text style={s.btnText}>Google로 로그인</Text>
        </Pressable>
      )}
      {err ? <Text style={s.err}>⚠️ {err}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "center", padding: 28, gap: 14 },
  logo: { width: 72, height: 72, borderRadius: 18, backgroundColor: C.accent, alignItems: "center", justifyContent: "center", alignSelf: "center" },
  logoMark: { color: C.accentInk, fontSize: 38, marginLeft: 6 },
  title: { color: C.text, fontSize: 28, fontWeight: "800", textAlign: "center" },
  sub: { color: C.dim, fontSize: 15, textAlign: "center", lineHeight: 22, marginBottom: 10 },
  card: { backgroundColor: C.card, borderRadius: 18, padding: 18, gap: 12, borderWidth: 1, borderColor: C.line },
  step: { color: C.text, fontSize: 14, lineHeight: 20 },
  code: { color: C.accent, fontSize: 34, fontWeight: "800", letterSpacing: 4, textAlign: "center", paddingVertical: 6 },
  btn: { backgroundColor: C.accent, borderRadius: 14, paddingVertical: 15, alignItems: "center" },
  btnText: { color: C.accentInk, fontSize: 16, fontWeight: "800" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  dim: { color: C.dim, fontSize: 13 },
  link: { color: C.dim, textAlign: "center", textDecorationLine: "underline", paddingTop: 4 },
  err: { color: C.warn, textAlign: "center", lineHeight: 20 },
});
