import { cancelRender, continueRender, delayRender } from "remotion";
// 무료·상업 사용 가능 폰트(SIL OFL 1.1) — engine/assets/fonts/OFL-*.txt
import gaegu from "../assets/fonts/Gaegu-Bold.ttf";
import jua from "../assets/fonts/Jua-Regular.ttf";


// 폰트가 다 불러와질 때까지 렌더를 기다린다(안 그러면 첫 장면이 기본 글꼴로 찍힘).
if (typeof document !== "undefined") {
  const handle = delayRender("폰트 불러오기");
  Promise.all([
    new FontFace("AC Jua", `url(${jua})`).load(),
    new FontFace("AC Gaegu", `url(${gaegu})`, { weight: "700" }).load(),
  ])
    .then((faces) => {
      faces.forEach((f) => document.fonts.add(f));
      continueRender(handle);
    })
    .catch((err) => cancelRender(err));
}
