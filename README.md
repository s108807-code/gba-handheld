# 掌機模擬器

在瀏覽器玩自己的 GBA／GB／GBC 遊戲檔。介面是原創設計，**不含任何商業遊戲**，只附一款原創範例「磚塊彈珠」。

- 遊戲與存檔只留在使用者自己的裝置，不會上傳。
- iPhone：用 Safari 打開網站 → 分享 → 加入主畫面，之後固定從圖示打開。
- 更新程式不會影響存檔；清除網站資料或刪除主畫面圖示會。請偶爾到「設定 → 匯出全部存檔」備份。

## 使用的開源程式

- 核心：[mGBA](https://github.com/mgba-emu/mgba)（MPL-2.0，授權全文見 `core/LICENSE-mgba.txt`），採用 [EmulatorJS](https://github.com/EmulatorJS/EmulatorJS) 以 RetroArch（GPL-3.0）編譯的 WebAssembly 版本。
