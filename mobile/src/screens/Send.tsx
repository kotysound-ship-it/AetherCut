// 8-4 휴대폰 → Mac: 새 프로젝트 만들기 · 촬영본 보내기. Mac AetherCut이 켜져 있으면 1분 안에 받아서 "내 영상"에 넣는다.
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { sendToMac, type PickedVideo } from "../google";
import { C } from "../theme";
import type { MobileProject } from "../types";

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.round(n / 1e6))}MB`);
const extOf = (mime: string) => (/quicktime/.test(mime) ? ".mov" : /webm/.test(mime) ? ".webm" : ".mp4");

export function Send({ project, onBack, onSent }: { project?: MobileProject; onBack: () => void; onSent: () => void }) {
  const [name, setName] = useState("");
  const [videos, setVideos] = useState<PickedVideo[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ ratio: 0, label: "" });
  const [err, setErr] = useState("");
  const abort = useRef<AbortController | null>(null);
  const isNew = !project;
  const total = videos.reduce((n, v) => n + v.size, 0);

  const pick = async () => {
    setErr("");
    const r = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["videos"],
      allowsMultipleSelection: true,
      selectionLimit: 0, // 16번: 개수 제한 없이 한꺼번에
      orderedSelection: true, // 누른 순서대로 번호(그 순서로 Mac "내 영상" m1, m2 …)
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current, // 원본 그대로(압축 안 함)
      quality: 1,
    });
    if (r.canceled) return;
    const picked = r.assets.map((a, i) => {
      const mime = a.mimeType ?? "video/mp4";
      let file = a.fileName ?? `video-${Date.now()}-${i + 1}${extOf(mime)}`;
      if (!/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file)) file += extOf(mime);
      return { uri: a.uri, name: file, size: a.fileSize ?? 0, mime };
    });
    setVideos((old) => [...old, ...picked.filter((p) => !old.some((o) => o.uri === p.uri))]);
  };

  const send = async () => {
    setErr("");
    setBusy(true);
    abort.current = new AbortController();
    await activateKeepAwakeAsync("send").catch(() => {});
    try {
      const what = isNew ? { type: "new" as const, name: name.trim() } : { type: "footage" as const, name: project.name, folder: project.folder };
      await sendToMac(what, videos, (ratio, label) => setProgress({ ratio, label }), abort.current.signal);
      onSent();
    } catch (e) {
      setErr(abort.current.signal.aborted ? "보내기를 멈췄어요. 올리던 촬영본은 지웠어요." : (e as Error).message);
    } finally {
      deactivateKeepAwake("send");
      setBusy(false);
    }
  };

  const canSend = !busy && (isNew ? Boolean(name.trim()) : videos.length > 0);

  return (
    <View style={{ flex: 1 }}>
      <Pressable onPress={busy ? undefined : onBack} style={s.back}>
        <Text style={[s.backText, busy && { opacity: 0.4 }]}>‹ {project ? project.name : "프로젝트"}</Text>
      </Pressable>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Text style={s.h1}>{isNew ? "새 프로젝트" : "촬영본 보내기"}</Text>
        <Text style={s.dim}>
          {isNew
            ? "Mac의 AetherCut에 새 프로젝트를 만들고, 고른 촬영본을 '내 영상'에 넣어 둬요."
            : `「${project.name}」의 '내 영상'에 촬영본을 넣어 둬요.`}
          {"\n"}Mac에서 AetherCut이 켜져 있으면 1분 안에 받아요. 꺼져 있으면 다음에 켤 때 받아요.
        </Text>

        {isNew ? (
          <View style={s.card}>
            <Text style={s.h2}>어떤 영상을 만들까요?</Text>
            <TextInput
              style={s.input}
              value={name}
              onChangeText={setName}
              placeholder="예: 육아템 추천"
              placeholderTextColor={C.dim}
              editable={!busy}
              returnKeyType="done"
            />
          </View>
        ) : null}

        <View style={s.card}>
          <Text style={s.h2}>촬영본{isNew ? " (선택)" : ""}</Text>
          {videos.map((v) => (
            <View key={v.uri} style={s.file}>
              <Text style={s.fileName} numberOfLines={1}>
                🎥 {v.name}
              </Text>
              <Text style={s.dim}>{v.size ? size(v.size) : ""}</Text>
              {!busy ? (
                <Pressable onPress={() => setVideos((old) => old.filter((o) => o.uri !== v.uri))} hitSlop={10}>
                  <Text style={s.remove}>✕</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {!videos.length ? <Text style={s.dim}>여러 개를 한꺼번에 고를 수 있어요: 영상을 차례로 눌러 ✓ 표시한 뒤 오른쪽 위 [추가]. 아이폰은 손가락으로 쭉 그으면 여러 개가 한 번에 골라져요.</Text> : null}
          <Pressable style={s.btn2} disabled={busy} onPress={() => void pick()}>
            <Text style={s.btn2Text}>{videos.length ? "＋ 더 고르기" : "사진 앱에서 영상 고르기"}</Text>
          </Pressable>
          {videos.length ? <Text style={s.dim}>모두 {videos.length}개 · {size(total)} · 원본 화질 그대로 보내요. 와이파이에서 보내는 걸 추천해요.</Text> : null}
        </View>

        {busy ? (
          <View style={s.card}>
            <View style={s.row}>
              <ActivityIndicator color={C.accent} />
              <Text style={s.body}>
                {progress.label || "준비 중…"} {Math.round(progress.ratio * 100)}%
              </Text>
            </View>
            <View style={s.bar}>
              <View style={[s.barFill, { width: `${Math.round(progress.ratio * 100)}%` }]} />
            </View>
            <Text style={s.dim}>다 보낼 때까지 이 화면을 켜 둬 주세요.</Text>
            <Pressable style={s.btn2} onPress={() => abort.current?.abort()}>
              <Text style={s.btn2Text}>멈추기</Text>
            </Pressable>
          </View>
        ) : null}
        {err ? <Text style={s.err}>⚠️ {err}</Text> : null}

        {!busy ? (
          <Pressable style={[s.btn, !canSend && { opacity: 0.4 }]} disabled={!canSend} onPress={() => void send()}>
            <Text style={s.btnText}>{isNew ? (videos.length ? `만들고 촬영본 ${videos.length}개 보내기` : "Mac에 새 프로젝트 만들기") : `촬영본 ${videos.length}개 보내기`}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  back: { paddingHorizontal: 16, paddingVertical: 8 },
  backText: { color: C.accent, fontSize: 17 },
  h1: { color: C.text, fontSize: 24, fontWeight: "800" },
  h2: { color: C.text, fontSize: 16, fontWeight: "800" },
  card: { backgroundColor: C.card, borderRadius: 16, padding: 16, gap: 10, borderWidth: 1, borderColor: C.line },
  input: { backgroundColor: C.card2, color: C.text, fontSize: 16, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 12 },
  file: { flexDirection: "row", alignItems: "center", gap: 8 },
  fileName: { color: C.text, fontSize: 14, flex: 1 },
  remove: { color: C.dim, fontSize: 16, paddingHorizontal: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.card2, overflow: "hidden" },
  barFill: { height: 6, backgroundColor: C.accent },
  btn: { backgroundColor: C.accent, borderRadius: 12, paddingVertical: 14, alignItems: "center" },
  btnText: { color: C.accentInk, fontSize: 16, fontWeight: "800" },
  btn2: { borderColor: C.accent, borderWidth: 1, borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  btn2Text: { color: C.accent, fontSize: 14, fontWeight: "700" },
  body: { color: C.text, fontSize: 14 },
  dim: { color: C.dim, fontSize: 13, lineHeight: 19 },
  err: { color: C.warn, lineHeight: 20 },
});
