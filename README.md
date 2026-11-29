# 地方之間｜自動化程式

## 整套流程，哪些已經交給程式

| 步驟 | 誰做 | 怎麼做 |
|---|---|---|
| 蒐集 | 你按一下 | Chrome 按「地方之間 巡查小幫手」→ 寫進活動正本「候選」分頁（不排程，遵守只在你按下時巡 FB 的規則） |
| 判斷① 初判 | **程式（新）** | `apps-script/自動初判.gs` 每小時把候選分頁 status 空白的列先判一輪：重複、店休／休館、日期已過、外縣市 → 自動標「自動不收：…」 |
| 判斷② 細判 | Claude | 只看初判後仍空白的列（以 11/27 那批為例，30 列只剩 3 列），寫簡介、配 E 編號 |
| 更新網站 | **程式（新）** | `site/build.mjs` 讀正本「近期與預告」，產生活動／展覽／電影三頁 HTML |
| 上架 | **程式（新）** | GitHub Actions 每天 04:30、16:30 自動跑上面那支，部署到 GitHub Pages |
| 移到「已過」 | 程式（原有） | Apps Script 每天 03:00 |

ChatGPT 之後不必再匯入與部署；網站內容直接跟著正本走。

## 第一次設定（約 15 分鐘，做一次就好）

### A. 自動初判（Apps Script）
1. 打開「活動正本｜地方之間」→ 擴充功能 → Apps Script。
2. 左側「檔案」旁按 ＋ → 指令碼 → 命名「自動初判」，把 `apps-script/自動初判.gs` 全部貼上，存檔。
3. 上方函式選單選 `dfj_installTrigger` → 執行 → 依提示授權。之後每小時自動跑；它只改「候選」分頁的 I 欄（status）和 J 欄（hint），已經有 status 的列不會動。

### B. 讓網站讀得到正本
1. 活動正本 → 檔案 → 共用 → 發布到網路。
2. 「連結」分頁：左邊選「近期與預告」，右邊選「逗號分隔值 (.csv)」→ 發布。
3. 複製出現的網址（等一下 C-4 要用）。
   注意：拿到這個網址的人都能讀「近期與預告」這一個分頁（其他分頁不會公開）。網站本來就要公開這些內容，所以沒有多公開什麼。

### C. GitHub Pages
1. 到 github.com 註冊或登入。
2. 右上 ＋ → New repository → 名稱填 `difang`，選 Public → Create。
3. 在新 repo 頁面按「uploading an existing file」，把這個資料夾裡的全部內容（含 `.github` 資料夾）拖進去 → Commit。
4. Settings → Secrets and variables → Actions → New repository secret：名稱 `SHEET_CSV_URL`，值貼 B-3 的網址。
5. Settings → Pages → Source 選「GitHub Actions」。
6. Actions 分頁 → 左邊「更新網站」→ Run workflow。約 1 分鐘後網站上線：`https://<你的帳號>.github.io/difang/`

之後想立刻更新：Actions → 更新網站 → Run workflow。
（GitHub 的規則：repo 連續 60 天沒有任何改動，排程會自動暫停；Actions 頁面會出現提示，按一下重新啟用即可。）

## notes 欄的特殊行（網站會讀）
`簡介：`、`頁面提醒：`、`地圖目的地：`、`頁面時間：`、`公開公告：`、`網站分類：電影`、`分場：2026-12-05 08:30–11:30；…`、`網站場次：[JSON]`；含「諮商相關」會加「身心／諮商」標籤；含「常態」且沒有結束日的列會放在「每週」。
網站只刊 `date_status` 為「已確認」、有 E 編號的列。

## 本機試跑
```
node site/build.mjs --csv 匯出的.csv --today 2026-11-28 --out dist
node test/judge.test.js
```
