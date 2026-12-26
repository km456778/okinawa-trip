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

## 家人地圖

家人地圖使用 Node.js 20 以上的服務。請讓同一個 HTTPS 網址提供網頁、Leaflet 及 `/api/family`。GitHub Pages 可以提供原有行程，位置同步則需要執行此服務的主機。

1. 執行 `npm ci` 安裝 Leaflet。
2. 以安全亂數產生家庭邀請金鑰，例如執行 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`，再把結果設定到主機的 `TRIP_ROOM_TOKEN` 環境變數。請勿把金鑰加入儲存庫或放在公開網址清單。
3. 執行 `npm start`。預設監聽 `127.0.0.1:8080`，可用 `TRIP_HOST` 和 `PORT` 調整。正式使用時由同一站的 HTTPS 反向代理或代管平台轉送流量給 Node。
4. 房主在家人間私下傳送 `https://你的主機/#family=金鑰`。受邀人用原本的行程密碼解鎖，再到地圖頁填暱稱並自行選擇是否分享。開啟網頁本身不會開始定位。

同步服務每人只留一筆最新位置在記憶體。按下停止會移除該裝置的位置。斷線或停止更新後，位置最多保留 50 秒。網頁回到前景時才會重新送出更新。邀請連結等同家庭房間的存取權，外流時可在主機環境變數更換金鑰並重新啟動服務。

同一瀏覽器會保存網站隨機產生的裝置碼和顯示暱稱。重新整理或重開分享會沿用同一台裝置的標記。使用另一個瀏覽器或清除網站資料後，網站會重新建立裝置碼。不需要用手機序號或瀏覽器指紋來辨識。分享時儲存新暱稱，家人會在原有標記看到變更，最後定位時間照舊。

儲存暱稱後即成為家庭清單的一員，即使尚未開啟定位。清單會區分分享中、已停止分享、位置未更新，以及尚未分享。最後定位時間使用日本時間。退出家庭清單時，會移除該裝置的暱稱和最後定位時間。

底圖使用 OpenStreetMap，瀏覽器會連到 OSM 下載目前地圖視窗的圖磚。家人位置標記由本頁自行繪製。執行 `npm test` 可驗證存取權、位置更新與移除。

### Render 代管

`render.yaml` 提供新加坡區的免費 Web Service 設定，建置時會先跑測試。Render 產生的 `TRIP_ROOM_TOKEN` 是標準 Base64。需要製作邀請連結時，在本機把它轉成 Base64URL，也就是把 `+` 換成 `-`、把 `/` 換成 `_`，再移除尾端的 `=`。只把完整邀請連結私下傳給家人。

設定 `TRIP_ROSTER_REDIS_URL` 可使用同區域 Render Key Value 的內部連線儲存家庭清單，讓網頁服務休眠後仍能讀取名單。資料只含裝置識別、暱稱、最後成功更新時間和停止狀態。座標只留在網頁服務記憶體。免費 Key Value 本身重新啟動時可能失去名單，家人再次開啟網頁會重新登記已保存的暱稱。沒有設定這個環境變數時，清單只保留在網頁服務的記憶體。
