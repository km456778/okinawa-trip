# 沖繩下一站

家庭旅行用的手機網頁：依目前位置推薦下一站，一鍵開 Google / Apple 地圖。資料已加密，需密碼進入。
網址（開啟 GitHub Pages 後）：https://km456778.github.io/okinawa-trip/

## 開發

本 repo 是公開的，**不可提交明文資料或密碼**。

- `src/template.html`：頁面原始碼（不含資料，`const ENC=/*ENC*/null` 由 build 填入）
- `src/data.json`：明文資料（PLACES 住宿/租車/機場、S 景點、DAYS 日期與當晚住宿）— 已 gitignore
- `index.html`：建置結果，GitHub Pages 直接提供

```bash
node tools/extract.mjs <密碼>            # 從 index.html 解出 src/data.json
# 修改 src/template.html 或 src/data.json
node build.mjs <密碼1> <密碼2>           # 重新加密並產生 index.html（每組密碼都能解）
```

密碼向 repo 擁有者索取，不寫進任何檔案或 commit 訊息。
