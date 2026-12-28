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

## 行程規劃

解鎖後，可從「行程」按日期加入景點、住宿、機場、租車站或自訂地點。每站可設定日本時間的預計抵達時間、停留分鐘和備註，並可移動順序或改排到另一日。兩個有座標的行程點會估算車程。頁面會提醒超出既存入場時段或看起來接不上的預排時間。

「景點」和「下一站」的卡片可直接加入行程。家人用原邀請連結加入房間後，「行程」會直接讀取與更新同一份雲端行程。家庭房間仍為空白時，可將這台裝置用舊版安排的路線一次帶入。加入後的家庭行程不會以本機草稿保存。

在「行程」點「貼上地圖連結」，可從 Google 地圖分享網址帶入地點名稱、圖釘座標及地圖連結。選好日期後加入家庭行程。只有座標或地圖代碼的網址可自行補名稱；縮短網址由家庭服務展開。

## 家人地圖

家人地圖使用 Node.js 20 以上的服務。請讓同一個 HTTPS 網址提供網頁、Leaflet 及 `/api/family`。GitHub Pages 可以提供原有行程，位置同步則需要執行此服務的主機。

1. 執行 `npm ci` 安裝 Leaflet。
2. 以安全亂數產生家庭邀請金鑰，例如執行 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`，再把結果設定到主機的 `TRIP_ROOM_TOKEN` 環境變數。請勿把金鑰加入儲存庫或放在公開網址清單。
3. 執行 `npm start`。預設監聽 `127.0.0.1:8080`，可用 `TRIP_HOST` 和 `PORT` 調整。正式使用時由同一站的 HTTPS 反向代理或代管平台轉送流量給 Node。
4. 房主在家人間私下傳送 `https://你的主機/#family=金鑰`。受邀人用原本的行程密碼解鎖，再到地圖頁填暱稱並自行選擇是否分享。開啟網頁本身不會開始定位。

同步服務每人只留一筆最新位置在記憶體。按下停止會移除該裝置的位置。斷線或停止更新後，位置最多保留 50 秒。網頁回到前景時才會重新送出更新。邀請連結等同家庭房間的存取權，外流時可在主機環境變數更換金鑰並重新啟動服務。

同一瀏覽器會保存網站隨機產生的裝置碼和顯示暱稱。重新整理或重開分享會沿用同一台裝置的標記。使用另一個瀏覽器或清除網站資料後，網站會重新建立裝置碼。不需要用手機序號或瀏覽器指紋來辨識。分享時儲存新暱稱，家人會在原有標記看到變更，最後定位時間照舊。

地圖頁預設勾選「在此裝置記住家庭房間」。邀請驗證成功後，同一瀏覽器關閉重開即可接回房間。取消勾選或退出家庭清單，即可清除此瀏覽器保存的邀請連結。

儲存暱稱後即成為家庭清單的一員，即使尚未開啟定位。清單會區分分享中、已停止分享、位置未更新，以及尚未分享。最後定位時間使用日本時間。退出家庭清單時，會移除該裝置的暱稱和最後定位時間。

底圖使用 OpenStreetMap，瀏覽器會連到 OSM 下載目前地圖視窗的圖磚。家人位置標記由本頁自行繪製。執行 `npm test` 可驗證存取權、位置更新與移除。

### Render 代管

`render.yaml` 提供新加坡區的免費 Web Service 設定，建置時會先跑測試。Render 產生的 `TRIP_ROOM_TOKEN` 是標準 Base64。需要製作邀請連結時，在本機把它轉成 Base64URL，也就是把 `+` 換成 `-`、把 `/` 換成 `_`，再移除尾端的 `=`。只把完整邀請連結私下傳給家人。

設定 `TRIP_ROSTER_REDIS_URL` 可使用同區域 Render Key Value 的內部連線儲存家庭清單，讓網頁服務休眠後仍能讀取名單。資料只含裝置識別、暱稱、最後成功更新時間和停止狀態。座標只留在網頁服務記憶體。免費 Key Value 本身重新啟動時可能失去名單，家人再次開啟網頁會重新登記已保存的暱稱。沒有設定這個環境變數時，清單只保留在網頁服務的記憶體。

家庭預排行程使用 `TRIP_PLAN_DATABASE_URL` 指定的持久 Postgres 資料庫，包含行程內容和版本。持有同一邀請連結的家人可以共編，寫入前會比對版本，避免覆蓋另一支手機已更新的內容。首次搬移前，先部署支援搬移鎖的版本並保持原本的 `TRIP_ROSTER_REDIS_URL` 和 `TRIP_ROOM_TOKEN`，再新增 Postgres 連線設定。啟動時會凍結舊行程寫入、搬移原有版本並切換到 Postgres。`/healthz` 的 `planStorage: "postgres"` 表示正式行程已接到持久資料庫。

### Cloudflare Workers 代管

用 Node.js 22.19 以上執行 `npm ci`、`npm test` 和 `npm run build:cloudflare`。Wrangler 從 `.cf-assets` 上傳網頁與 Leaflet，會保留 Cloudflare 版本的舊邀請連結辨識。使用 Cloudflare Workers Free 和 SQLite-backed Durable Objects。

1. 先把支援家庭名單搬移的版本部署到 Render，保持原站的 `TRIP_MOVE_ORIGIN` 空白。
2. 以原邀請授權從 Render 的 `/api/family/migration-roster` 唯讀取得名單。部署 Worker，將原本的 `TRIP_ROOM_TOKEN` 和 `TRIP_PLAN_DATABASE_URL` 設為 Worker Secrets，使兩站的行程共用同一筆 Neon 資料和版本。第一次讀取家庭地圖前，將名單陣列設為臨時 Secret `TRIP_INITIAL_ROSTER`。核對 Durable Object 中的名單後移除臨時 Secret。即時座標只存在記憶體，並遵循原有的到期及停止分享規則。
3. 從 Worker 驗證原邀請、家庭名單與同一份行程後，在 Render 設定 `TRIP_MOVE_ORIGIN` 為新站的 HTTPS origin。開舊邀請會保留原房間並轉接；有本機資料的瀏覽器可選擇帶著草稿和暱稱開啟新版。「帶入」會在加入尚未建立行程的家庭房間後出現。原網址帶 `?legacy=1` 可以查看原站的本機資料，家庭地圖會用 Cloudflare 的同一個房間。

驗收可用 Wrangler 的 `verification` 環境、獨立金鑰和已初始化的 Neon 測試房間，避免寫入正式行程或地圖。Worker 的 `/healthz` 回報執行環境，正式驗收仍需用邀請呼叫家庭行程和家庭地圖 API。

### 家庭管理裝置

以 Worker 的 `TRIP_ROSTER_ADMIN_ID` 指定一台已在家庭名單上的裝置，值取自授權名單中的成員 ID。權限由該瀏覽器保存的裝置碼驗證，與暱稱無關。管理裝置可移除其他成員和換發邀請。被移除的裝置會停止分享，只有手動儲存暱稱或主動分享時才會重新加入名單。

管理裝置換發後，原邀請失效，家人使用新邀請重新加入同一份行程。部署用的 `TRIP_ROOM_TOKEN` 維持原值，作為房間、行程資料及裝置 ID 的固定依據。啟用新版本前，先讓 Render 的轉接服務代理家庭 API，讓舊入口也以 Worker 判斷哪個邀請有效。
