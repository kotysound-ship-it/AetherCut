// AetherCut 모바일 — Mac 앱의 짝꿍(8단계 1차): 구글 로그인 → 프로젝트 진행 상황 · 스크립트 · 완성 영상 보기/공유
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, BackHandler, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { loadAuth, signOut, type Auth } from "./src/google";
import { Detail } from "./src/screens/Detail";
import { Login } from "./src/screens/Login";
import { Projects } from "./src/screens/Projects";
import { Send } from "./src/screens/Send";
import { C } from "./src/theme";
import type { MobileProject } from "./src/types";

export default function App() {
  const [auth, setAuth] = useState<Auth | null | undefined>(undefined);
  const [open, setOpen] = useState<MobileProject | null>(null);
  const [send, setSend] = useState<{ project?: MobileProject } | null>(null);
  const [listKey, setListKey] = useState(0);
  useEffect(() => void loadAuth().then(setAuth), []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (send) {
        setSend(null);
        return true;
      }
      if (!open) return false;
      setOpen(null);
      return true;
    });
    return () => sub.remove();
  }, [open, send]);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <StatusBar style="light" />
        {auth === undefined ? (
          <View style={{ flex: 1, justifyContent: "center" }}>
            <ActivityIndicator color={C.accent} />
          </View>
        ) : !auth ? (
          <Login onDone={setAuth} />
        ) : send ? (
          <Send
            project={send.project}
            onBack={() => setSend(null)}
            onSent={() => {
              setSend(null);
              setOpen(null);
              setListKey((k) => k + 1); // 목록에 "Mac 받기 대기 중" 표시
            }}
          />
        ) : open ? (
          <Detail p={open} onBack={() => setOpen(null)} onSend={() => setSend({ project: open })} />
        ) : (
          <Projects key={listKey} email={auth.email} onOpen={setOpen} onNew={() => setSend({})} onSignOut={() => void signOut().then(() => setAuth(null))} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
