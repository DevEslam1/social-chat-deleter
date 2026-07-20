# Social Chat Deleter & Filter

An elegant, automated assistant to manage and clean up your social media chats on Facebook Messenger and Instagram. With powerful date filters, custom whitelists, and background automation, you can maintain your privacy and organize your inbox effortlessly.

## 🚀 Features

- **Automated Deletion**: Batch delete chats on Facebook Messenger and Instagram without manual repetitive clicks.
- **Advanced Filtering**: Filter chats by date range or select all for a complete cleanup.
- **Whitelist Protection**: Keep conversations with your loved ones, important contacts, or specific users safe from deletion.
- **Background Mode**: Runs in the background so you can continue using your browser while it works.
- **Beautiful User Interface**: A modern, sleek dashboard interface with light/dark modes, status monitoring, and real-time deletion logs.
- **Privacy First**: All processing runs locally in your browser. No data is sent to external servers.

---

## 🛠️ Installation

Since this is a developer extension, you can load it directly into Google Chrome or any Chromium-based browser (Edge, Brave, Opera, etc.):

1. Download or clone this repository to your local machine.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** by toggling the switch in the top-right corner.
4. Click the **Load unpacked** button in the top-left corner.
5. Select the folder containing these extension files (the folder containing `manifest.json`).
6. The **Social Chat Deleter & Filter** extension is now installed and ready to use!

---

## 📖 How to Use

1. Click on the extension icon in your browser toolbar to open the dashboard.
2. Configure your options:
   - **Date Filter**: Select a date range or toggle "Delete All".
   - **Whitelist**: Add usernames or IDs that you wish to preserve.
3. Click the **Start Deletion** button.
4. Keep the target social media tab open as the extension executes the cleanup process. You can monitor the progress bar and real-time logs directly in the popup.

---

## 💻 Tech Stack

- **HTML5 & CSS3**: Custom modern styling with smooth animations.
- **JavaScript (ES6)**: Standard browser extensions API (Manifest V3), Service Worker background scripts, and DOM manipulation content scripts.

---

## 🔒 Permissions Used

This extension requests minimal permissions to function safely:
- `storage`: To save your settings, whitelists, and filters locally.
- `activeTab` & `scripting`: To interact with the chat interface.
- `notifications`: To alert you when a task has completed.
- `tabs`: To manage the social media pages during deletion.
- Host permissions for `facebook.com`, `messenger.com`, and `instagram.com` to target chat controls.

---

## 📄 License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
