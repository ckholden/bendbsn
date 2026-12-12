# BENDBSN Project - Nursing Documentation App

## Project Overview
- **Repository**: https://github.com/ckholden/bendbsn.git
- **Live Site**: https://bendbsn.com
- **Main App**: /app/index.html
- **Login Page**: /index.html
- **Deployed via**: GitHub Pages

## Tech Stack
- Firebase Realtime Database & Auth
- Vanilla JavaScript (no frameworks)
- Static HTML hosted on GitHub Pages
- Google Apps Script API for user management
- PWA enabled (manifest.json, sw.js)

## Site Structure
- `/` - Login page (index.html)
- `/home/` - Home dashboard with hero CTA and nav cards
- `/app/` - Main documentation generator (RN Notes) — largest page (~9,200 lines)
- `/resources/` - Clinical references, calculators, drug lookup
- `/apa/` - APA 7th Edition paper generator (students only - instructors redirected)
- `/clinical/` - Clinical Assessment Packet builder (students only)
- `/clinical/packet/` - Clinical packet sub-page
- `/clinical/standalone/` - Standalone AL/Memory-Care assessment packet (legacy — opts out of shared design system)
- `/careplan/` - Care Plan Builder
- `/sbar/` - SBAR Handoff generator
- `/rotationlog/` - Clinical rotation log
- `/profile/` - User profile page
- `/admin/` - Admin panel (user mgmt, login history, per-user diagnostics)
- `/tos/`, `/privacy/` - Terms of Service / Privacy Policy (standalone, own header)
- `/offline/` - PWA offline fallback page
- `/shared/` - Shared header/toast CSS + JS, clinical-ui tokens (included by all app pages)

## Security Invariants (July 2026 audit — DO NOT REGRESS)

These were fixed in the July 2026 security pass. Preserve them:

1. **Role escalation is blocked in `database.rules.json`.** A user can write their own
   `userProfiles/{uid}`, but `.validate` on `role_id` (and legacy `role`) forbids
   setting the value `instructor`/`Instructor` unless the caller is ALREADY admin or
   instructor. Never remove these `.validate` rules — without them any student can
   self-promote to instructor via the Firebase console and read every user's profile +
   login history. `isAdmin` has the same guard.
2. **Instructor is not self-assignable at signup.** `index.html` filters `instructor`
   out of the registration + Google-role dropdowns via `SELF_SIGNUP_BLOCKED_ROLES`.
   Instructors are promoted from the admin panel (which writes as admin). If you add
   privileged roles, add them to that array AND to the rules `.validate`.
3. **`emr-clinical/packets/{uid}`** (Clinical Packet storage) is owner-only read/write.
   The Sim EMR `emr` node was retired Nov 2026: never re-add it, and never prefix-match
   `emr` when editing rules.
4. **Apps Script and the Users Google Sheet are retired** (Dec 11, 2026). The Sheet was
   deleted, which took its bound Apps Script (and the old `?token=` endpoint) with it.
   The site no longer calls Apps Script anywhere, and `script.google.com` is out of
   every CSP except `app/` (remove it there next time that page is edited). Firebase
   (`userProfiles`, `loginHistory`) is the only user store. Never re-add a Sheet or
   Apps Script copy of user or sign-in data.
7. **Email goes only to the account's own auth address** (Dec 2026). Welcome emails are
   sent server-side by Resend from `functions/index.js`, to the Firebase Auth email,
   for accounts under 7 days old, once per account (server-only `welcomeEmailLog`).
   `userProfiles/{uid}/email` is `.validate`d to match `auth.token.email` (admins and
   instructors excepted), and clients cannot write `notificationLog`. EmailJS and
   formsubmit are retired: never re-add them or any client-side mail sender.
8. **Email verification for new email/password accounts** (Dec 2026). Accounts created after
   `VERIFY_EMAIL_AFTER` (2026-12-12T00:00Z, defined in both `index.html` and `shared/header.js`;
   keep them equal) must confirm their address: the sign-in page shows a "Check your email"
   modal, and header.js sends an unverified session on any other page back to `/`. Google
   accounts and older accounts are exempt. The link is sent by the `sendVerificationEmail`
   callable (Resend, hello@bendbsn.com, own Auth address only, 1/min and 5/day per account in
   server-only `verifyEmailLog`), falling back to Firebase's own email if the function fails.
   This is a client-side gate; the database rules do not check `email_verified`.
5. **Login error handling** (`index.html`): infra failures (network / expired API key /
   internal) show a "connection problem, not your password" message — do NOT collapse
   this back into the generic "Invalid email or password" catch-all. That masking is
   what hid the July 3 API-key outage.
6. **Idle auto-logout**: 3 pages (app/home/resources) have their own inline 30-min
   logout. `shared/header.js` provides a fallback for all OTHER authed pages, skipped
   by path for those 3 to avoid double timers.

## Performance & Accessibility Improvements (Jan 2026)

### Script Loading Optimization
- **IMPORTANT**: Firebase SDK scripts must NOT use `defer` - they must load synchronously before inline scripts that use Firebase
- Preconnect hints for Firebase, CDN domains (gstatic.com, jsdelivr.net, cdnjs.cloudflare.com)
- Export libraries (jsPDF, docx, FileSaver) lazy-loaded on demand (~170KB saved)

### Firebase Optimizations
- Listener cleanup on page unload (`cleanupFirebaseListeners()`)

### Accessibility (WCAG)
- ARIA labels on all interactive elements
- `role="navigation"`, `role="dialog"`, `role="tablist"`, `role="tab"` attributes
- `aria-expanded` for expandable menus
- `aria-live="polite"` for dynamic content (badges, toasts)
- Keyboard navigation (ESC to close modals)
- Focus management with `:focus-visible` styles

### UI/UX Improvements
- Toast notifications replace all `alert()` calls (`showToast()` function)
- `showConfirmModal()` and `showPromptModal()` replace all `confirm()`/`prompt()` calls (in `shared/header.js`)
- Loading states on export buttons (`btn-loading` class)
- Debounced NANDA search (300ms)

### Service Worker (sw.js)
- Versioned cache — **`CACHE_VERSION` lives in `sw.js` (check the file for the current value; bump it on every deploy).** Do not trust a version number written elsewhere in these notes.
- Network-first for HTML pages (constant is named `STALE_WHILE_REVALIDATE` for historical reasons but behaves network-first)
- `/admin/` is always fetched fresh (never cached)
- Automatic old cache cleanup on activation
- Support for `SKIP_WAITING` and `CLEAR_CACHE` messages
- Precaches all app pages + `/shared/*` for offline use

## Shared Header System (Feb 2026)

### Files
- `/shared/header.css` — All header styles (56px height, 38px logo, mobile responsive) + confirm modal CSS + offline banner CSS
- `/shared/header.js` — Auto-sets logo href; auto-injects header; provides `showConfirmModal()`, `showPromptModal()`, offline detection banner

### Usage
All 10 pages include:
```html
<link rel="stylesheet" href="/shared/header.css">  <!-- in <head> -->
<script src="/shared/header.js"></script>            <!-- before </body> -->
```
Header HTML is kept inline for instant render (no FOUC).

### Branding (C High Desert, Nov 2026)
- **Mark**: a Juniper disc with a Snow skyline and a Rabbitbrush cross. The one canonical
  skyline path lives in `icons/src/mark.svg`; `icons/src/mark-16.svg` is the 16 px optical variant.
- **Wordmark**: `/logo.svg` (Basalt text, light grounds) and `/logo-dark.svg` (Snow text, the
  Basalt header). The text is outlined to paths, because an `<img>` SVG cannot use web fonts.
- **Icons**: `/favicon.svg` (adds a Snow ring on dark tabs), `/favicon.ico`, favicon PNGs,
  `/apple-touch-icon.png`, `icons/icon-*.png` and maskable `android-chrome-*.png`, plus `/og-image.png`.
- **Regenerate** from the SVG sources in `icons/src/`: run `python -I scripts/outline-wordmark.py`
  (only when the wordmark, tagline or mark changed; needs fonttools + brotli), then
  `node scripts/generate-assets.js` from the repo root (needs `sharp`). Both are deterministic.
- `/logo.png` is now a PNG of the light wordmark. The old stethoscope art and its ChatGPT
  source are retired.

### Design system notes (Dec 2026, redesign Part E)
- Tokens are `--clx-*` in `shared/clinical-ui.css`. Type scale `--clx-type-xs…3xl` =
  12/13/15/17/21/28/40. `--clx-type-legacy-*` only keeps older pages at their old sizes;
  don't use it in new code. `--clx-panel-*` is retired.
- Shared table styling is opt-in: add `class="clx-table"`. The packet's `cap-*` tables
  are listed in the selector by their own classes, because `cap-renderers.js` is frozen.
- tos/privacy load `/shared/theme-init.js` (their CSP blocks inline scripts).
- Fonts are self-hosted (`/shared/fonts/`); no Google Fonts hosts in any CSP.
- RN Notes chip rows and rich-text toolbars use roving tabindex (one Tab stop per
  group); `/app/?format=<type>[&resume=1]` and `/app/#doc=<id>` deep links come from Home.

### Docx Export CDN
- **IMPORTANT**: Must use `build/index.umd.js` (NOT `build/index.js` which is ES module and won't expose `docx` global)
- APA/Clinical: `https://unpkg.com/docx@8.2.2/build/index.umd.js`
- App page: lazy-loaded from `https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.min.js`

## Retired features (Sept–Nov 2026)

- **Sim EMR (`/emr/`)**, retired Nov 3, 2026: not used. `/emr/index.html` is the same
  redirect stub as the other retired pages, `emr/seed-data.js` and `emr/scenarios.js` were
  deleted, and the sidebar links, `sw.js` entries and the never-called "New: Sim EMR"
  onboarding modal in `shared/header.js` / `header.css` are gone. The `emr` rules node was
  removed (root deny); its RTDB data is deleted from the Firebase Console only after the
  stub is live, because the old page re-seeded `/emr` on load. **`emr-clinical` is the
  Clinical Assessment Packet's storage and stays.**
- **Lab Schedule generator (`/labsched/`)**, retired Sept 25, 2026: no longer used. Same treatment as the others: the page is a redirect stub to `/home/`, the sidebar links and the `sw.js` entries are gone. It had no Firebase data or rules.

The Slack-style chat (`/chat/`), the Community Hub (`/community/`) and the AI nursing
assistant (`/ai/`) were retired. Do not describe them as current behaviour, and do not
re-add their nav links, rules, or functions.

- **Pages**: `/chat/index.html`, `/community/index.html` and `/ai/index.html` are now
  redirect stubs to `/home/` (meta refresh + `location.replace`, `noindex`). Their
  sidebar/mobile-nav links, `sw.js` precache entries, and the chat/presence code in
  `shared/header.js` / `shared/header.css` were removed.
- **Cloud Functions**: `cleanupStalePresence`, `onDMSent` and `onChatMention` were
  deleted from `functions/index.js`. They must also be removed from Firebase — run
  `firebase deploy --only functions` and accept the prompt to delete functions missing
  from source. Current functions (Dec 2026): `sendDailyWelcomeEmails` (daily catch-up),
  `sendWelcomeEmailOnSignup` (RTDB create trigger; also emails the owner a new-account
  notice), `adminSendWelcomeEmail` and `sendTestWelcomeEmail` (admin-only callables),
  `onTicketCreated` (emails the owner about new `appTickets`, capped per day), `sendVerificationEmail` (callable; the sign-up confirm link),
  `setAdminClaim`, `bootstrapAdminClaims`, `backfillTenantId`. Mail goes through Resend
  (secret `RESEND_API_KEY`).
- **Database rules**: the `chat`, `directMessages`, `community`, `groupChats`,
  `userFCMTokens`, `userDMs` and `userLastSeen` nodes were removed from
  `database.rules.json`, so those paths now fall under the root deny. Existing RTDB
  data under them was NOT deleted — purge it from the Firebase console when convenient.
- **Kept on purpose**: `banned` (ban system), `announcements` (alert/FYI banners) and
  `notificationLog` (welcome-email log) are unrelated to this removal and stay live.
- **Service worker**: `CACHE_VERSION` was bumped to `v221` for this change (as always,
  `sw.js` is the source of truth for the current value).
- **Push notifications / FCM**: gone with the chat. No page requests an FCM token and `sw.js` has no
  messaging handlers (the Med Timer on `/resources/` still uses the local browser
  Notification API, which is unrelated to push).
- **Apps Script AI proxy**: the Groq-backed `handleAIRequest` path in the deployed
  Apps Script is now dead code. Revoke the Groq API key (see
  `HANDOFF-groq-model-deploy.md` in the PARENT `BendBSN/` folder) and drop the handler
  the next time the script is edited.

---

---

> **⚠️ Everything below is a historical, dated changelog (Jan 2025 – Feb 2026).**
> It is kept for provenance but is NOT a reliable description of current state —
> version numbers, "current" markers, and "pending" items are frozen at their
> write date. For current facts see the sections above and the actual source
> (`sw.js` for the SW version, `database.rules.json` for rules, page files for features).

## Key Features Implemented (Jan 2025)

### 1. Bottom Toolbar Navigation
- Fixed bottom navigation bar on all pages
- Items: Home, RN Notes, Chat, AI, Community, Resources, More
- "More" menu expands upward with: Dark Mode, Lock, Full Screen, Sched Generator, APA Generator, Clinical Packet, Feedback, Logout
- Mobile-first design with proper touch targets

### 2. Dark Mode
- CSS variables in `:root` and `[data-theme="dark"]`
- Toggle via More menu
- Persists in localStorage (`bsn9b_theme`)

### 3. Document History
- Firebase path: `/userDocuments/{sanitizedEmail}/`
- Save/load/delete nursing notes
- Search/filter by patient name or note type

### 4. Direct Messages
- Firebase path: `/directMessages/{conversationId}/`
- Tabbed interface (Group/Direct) in chat widget
- Purple badge for DM notifications
- Real-time updates

### 5. Community Hub
- Firebase path: `/community/posts/`
- Categories: Announcements, Study Tips, Career, NCLEX
- Create/view posts with likes
- Pinned posts support

### 6. Clinical Toolkit (Resources page)
- Pediatric vital signs reference
- Pain assessment scales (FLACC, NRS)
- Glasgow Coma Scale calculator
- APGAR Score calculator
- SBAR Communication template
- Head-to-Toe assessment checklist

### 7. PWA Support
- manifest.json for app installation
- Service Worker (sw.js) for offline caching
- Apple touch icon support
- Theme color meta tags

## UI Components

### Bottom Toolbar
```css
.bottom-toolbar - Fixed bottom nav
.toolbar-item - Nav item (link or button)
.more-menu - Expandable menu
.more-menu-item - Menu action button
```

### Chat/AI Widgets
- Position: `bottom: 80px` (above toolbar)
- z-index: 999 (below toolbar's 1000)
- Chat toggle: bottom-right
- AI toggle: bottom-left

## Session Storage Keys
- `bsn9b_auth`: Authentication flag
- `bsn9b_user`: User email
- `bsn9b_displayName`: Display name
- `bsn9b_uid`: Firebase UID
- `bsn9b_theme`: Theme preference (localStorage)

## Firebase References
- `database.ref('chat/messages')` - Group chat
- `database.ref('directMessages')` - DMs
- `database.ref('userDocuments')` - Saved docs
- `database.ref('chat/presence')` - Online users
- `database.ref('community/posts')` - Community posts
- `database.ref('announcements')` - Alert/FYI banners

## Key Functions

### Navigation
- `toggleMoreMenu()` - Show/hide More menu
- Close on outside click

### Dark Mode
- `initTheme()` - Initialize theme on page load
- `toggleDarkMode()` - Switch themes
- `updateThemeIcon()` - Update menu icon

### Document History
- `saveToHistory()` - Save current form to Firebase
- `loadDocumentHistory()` - Fetch saved documents
- `loadDocument(docId)` - Load doc into form
- `deleteDocument(docId)` - Remove document

### Direct Messages
- `getConversationId(email1, email2)` - Generate conversation ID
- `switchChatMode(mode)` - Toggle group/dm view
- `startDMConversation(partnerName)` - Open DM
- `sendDM(event)` - Send direct message

### Community
- `createPost(event)` - Create new post
- `filterCategory(category)` - Filter by category
- `likePost(postId)` - Like a post
- `renderPosts()` - Render post feed

### Clinical Tools
- `calculateAPGAR()` - Calculate APGAR score
- `calculateDripRate()` - IV drip calculator
- `calculateDosage()` - Medication dosage calculator
- `calculateWeightDose()` - Weight-based dosing

### Session
- `logout()` - Full logout with Firebase signOut
- `lockScreen()` - Quick lock (session clear only)

## Error Handling
- All async functions have try-catch blocks
- Null checks on DOM elements and Firebase data
- Optional chaining for nested properties
- XSS protection via HTML escaping in messages

## Chat System Architecture (Jan 2025 - IMPORTANT)

### Critical: Inline JavaScript Only
The chat system MUST use **inline JavaScript** on each page. External `chat.js` causes timing/initialization issues due to IIFE pattern and Firebase auth checks.

**Working Architecture:**
- `/app/index.html` - Has ~1,400 lines of inline chat JS (the reference implementation)
- `/home/index.html` - Copy of inline chat JS
- `/community/index.html` - Copy of inline chat JS
- `/resources/index.html` - Copy of inline chat JS (with prefixed variables)

### Required HTML Elements (must exist before script runs)
```html
<!-- Alert/FYI Banners -->
<div id="alertBanner">...<span id="alertText"></span></div>
<div id="fyiBanner">...<span id="fyiText"></span></div>

<!-- Chat Widget -->
<div id="chatWidget">
  <button id="chatToggle" onclick="toggleChat()">💬</button>
  <span id="chatBadge"></span>
  <span id="dmBadge"></span>
  <div id="chatBox">
    <div id="chatTitle"></div>
    <div id="onlineCount"></div>
    <div id="userList"><div id="userListNames"></div></div>
    <div id="groupChatView">
      <div id="chatMessages"></div>
      <div id="mentionDropdown"></div>
      <input id="chatInput">
    </div>
    <div id="dmView">...</div>
  </div>
</div>
```

### Variable Naming for /resources/
The resources page has existing `currentUsername` variable. Chat code uses:
- `chatCurrentUsername` instead of `currentUsername`
- `chatDisplayName` instead of `displayName`
- `fetchAllUsersForChat()` instead of `fetchAllUsers()`

### Chat Code Structure (in order)
1. Firebase refs: `chatRef`, `presenceRef`, `bannedRef`, `announcementsRef`
2. `setupAnnouncementListener()` - Alert/FYI banners
3. Auth state handler and ban checks
4. Chat state variables: `chatOpen`, `unreadCount`, `lastReadTimestamp`
5. Notification functions: `playNotificationSound()`, `toggleChatSound()`, etc.
6. `toggleChat()` - Open/close chat widget
7. `sendMessage(event)` - Send group chat message (includes admin commands)
8. Utility functions: `formatTime()`, `formatMessageWithMentions()`, `scrollToBottom()`
9. `setupChatListener()` - Main message rendering
10. Connection monitoring
11. DM functions (~480 lines): All direct message functionality
12. Presence tracking: Online users, `toggleUserList()`
13. @Mention autocomplete: `fetchAllUsers()`, `showMentionDropdown()`, event listeners

### Service Worker Caching Issue
After deploying updates, users may see old cached code. Solutions:
1. Hard refresh: `Ctrl+Shift+R` (Windows) or `Cmd+Shift+R` (Mac)
2. Unregister service worker: DevTools → Application → Service Workers → Unregister
3. Clear browser cache

### Debug Logging (removed Jan 2025)
Debug logs were removed from production. To re-add for troubleshooting, add these console.log statements with 🔥 emoji prefix:
- After `// ========== CHAT SYSTEM`: `console.log('🔥 CHAT SYSTEM INIT START');`
- In `toggleChat()`: `console.log('🔥 toggleChat called');` and `console.log('🔥 chatBox found:', !!chatBox);`
- After chatInput/mentionDropdown declarations: `console.log('🔥 chatInput found:', !!chatInput);`
- Before `// ========== END CHAT SYSTEM`: `console.log('🔥 CHAT SYSTEM INIT COMPLETE');`

**Note:** Null checks on `chatInput` event listeners were kept for safety.

### Admin Commands (in sendMessage)
Only for admin emails (`christiankholden@gmail.com`, `holdenc`):
- `alert/message` - Set red alert banner
- `alert/clear` - Clear alert banner
- `fyi/message` - Set yellow FYI banner
- `fyi/clear` - Clear FYI banner
- `chat/clear` - Clear all chat messages

---

## Admin Panel - Community Moderation (Jan 2026)

### Overview
The admin panel (`/admin/index.html`) includes comprehensive community post moderation controls, allowing administrators to manage posts and replies from the Community Hub.

### Firebase Reference
```javascript
const communityPostsRef = database.ref('community/posts');
```

### State Variables
```javascript
let allCommunityPosts = [];  // Cached posts array
let currentPostId = null;     // Currently viewed post in modal
```

### UI Components

#### Quick Stats
- Added "Community Posts" stat box showing total post count (`#statPosts`)

#### Action Bar Buttons
- **Community Stats** (purple) - Opens statistics modal
- **Clear All Posts** (red) - Deletes all posts with double confirmation

#### Community Posts Card
- Spans 2 columns in the grid layout
- Category filter dropdown: All, Announcements, Study Tips, Career, NCLEX, General
- Table columns: Title, Author, Category, Stats (likes/replies), Actions
- Actions per post: View, Pin/Unpin, Delete
- Pinned posts show 📌 icon and appear first

#### Post Detail Modal (`#postDetailModal`)
- Full post content with category badge
- Pin status indicator
- Author name and timestamp
- Pin/Unpin button
- Delete Post button
- Replies list with individual delete buttons

#### Community Stats Modal (`#communityStatsModal`)
- Total posts, replies, likes, pinned count
- Top contributor (name + post count)
- Posts by category with progress bars

### Admin Functions

| Function | Purpose |
|----------|---------|
| `loadCommunityPosts()` | Fetch all posts, apply filter, render table |
| `viewPostDetail(postId)` | Open modal with full post content |
| `loadPostReplies(postId, replies)` | Render replies in modal |
| `deleteReply(postId, replyId)` | Delete specific reply, refresh view |
| `togglePostPin()` | Pin/unpin post from modal |
| `quickTogglePin(postId, pinned)` | Pin/unpin from list view |
| `deletePostAdmin()` | Delete post from modal |
| `quickDeletePost(postId, title)` | Delete post from list view |
| `clearAllPosts()` | Delete ALL posts (double confirm) |
| `showCommunityStats()` | Open statistics modal |
| `closeCommunityStats()` | Close statistics modal |
| `renderCommunityStats()` | Calculate and display analytics |
| `closePostDetail()` | Close post detail modal |

### Helper Functions

| Function | Purpose |
|----------|---------|
| `getCategoryLabel(cat)` | Get display name for category |
| `getCategoryColor(cat)` | Get color for category badge |
| `formatTimeAgo(timestamp)` | Format relative time (e.g., "2h ago") |
| `escapeHtml(text)` | XSS protection for user content |

### Category Colors
```javascript
{
  'announcements': '#e94560',  // Red/pink
  'study-tips': '#28a745',     // Green
  'career': '#007bff',         // Blue
  'nclex': '#ff9800',          // Orange
  'general': '#6c757d'         // Gray
}
```

### Real-time Updates
```javascript
// In initAdmin()
communityPostsRef.on('value', () => loadCommunityPosts());
```

### Post Sorting Logic
1. Pinned posts first
2. Then by timestamp (newest first)

### Security
- All user content escaped via `escapeHtml()` before rendering
- Delete operations require confirmation
- Clear All requires double confirmation
- Admin password required to access panel

---

## Session Notes (Feb 2026)

### Completed This Session

#### 1. Chat Channels Redesign (Slack-style)
- Replaced dropdown channel selector with sidebar list
- Added per-channel unread badges
- Collapsible "CHANNELS" and "DIRECT MESSAGES" sections
- Visual channel/DM switching
- Files modified: `/app/index.html`

#### 2. Admin Login History Management
- Added "Clear All" button to delete all login history
- Added 🗑️ delete button for individual entries
- Checkbox selection for bulk delete
- Files modified: `/admin/index.html`

#### 3. Login History Bug Fixes
- Fixed race condition: login history write now completes before redirect
- Made `logLoginEvent` async and awaited in login handler
- Added session validation on all pages to prevent corrupted entries from heartbeat
- Files modified: `/index.html`, `/app/index.html`, `/home/index.html`, `/community/index.html`, `/resources/index.html`, `/admin/index.html`

#### 4. PDF/Word Export Date Fix
- Fixed date parsing in `getFormData()` - now correctly parses MM/DD/YYYY format
- Added `noteDateForFilename` for safe filenames (no slashes)
- Fixed `clearForm()` to use `formatDateDisplay()` instead of broken `valueAsDate`
- Files modified: `/app/index.html`

#### 5. Delete User Feature
- Added 🗑️ delete button next to each user in Registered Users
- Deletes from Firebase userProfiles, Google Sheet, and banned list
- Opens Firebase Console link for Auth account deletion
- Files modified: `/admin/index.html`

#### 6. Role Update Without Login
- Modified `updateUserRole()` to work even if user hasn't logged in
- Updates both Firebase profile (if exists) AND Google Sheet
- Files modified: `/admin/index.html`

### Still Pending (as of Feb 3, 2026)

#### 1. Google Apps Script Actions Needed
Add these actions to your Google Apps Script (required for admin panel delete/role features):

**deleteUser action:**
```javascript
if (action === 'deleteUser') {
  var username = e.parameter.username;
  var email = e.parameter.email;
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Users');
  var data = sheet.getDataRange().getValues();

  for (var i = data.length - 1; i >= 1; i--) {
    if (data[i][0] === username || data[i][4] === email) {
      sheet.deleteRow(i + 1);
      return ContentService.createTextOutput(JSON.stringify({success: true}))
        .setMimeType(ContentService.MimeType.JSON);
    }
  }
  return ContentService.createTextOutput(JSON.stringify({success: false, error: 'User not found'}))
    .setMimeType(ContentService.MimeType.JSON);
}
```

**updateRole action:**
```javascript
if (action === 'updateRole') {
  var email = e.parameter.email;
  var role = e.parameter.role;
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Users');
  var data = sheet.getDataRange().getValues();

  var roleColIndex = 6;  // Adjust to your role column (0-indexed)

  for (var i = 1; i < data.length; i++) {
    if (data[i][4] === email) {  // Adjust email column index
      sheet.getRange(i + 1, roleColIndex + 1).setValue(role);
      return ContentService.createTextOutput(JSON.stringify({success: true}))
        .setMimeType(ContentService.MimeType.JSON);
    }
  }
  return ContentService.createTextOutput(JSON.stringify({success: false, error: 'User not found'}))
    .setMimeType(ContentService.MimeType.JSON);
}
```

#### 2. Service Worker Cache
- Current version: `v21`
- If seeing stale code, hard refresh (`Ctrl+Shift+R`) or clear site data

### Key Files Modified This Session
| File | Changes |
|------|---------|
| `/index.html` | Async login event, awaited before redirect |
| `/app/index.html` | Chat sidebar redesign, date fix, session validation |
| `/home/index.html` | Session validation fix |
| `/community/index.html` | Session validation fix |
| `/resources/index.html` | Session validation fix |
| `/admin/index.html` | Login history delete, user delete, role update |
| `/sw.js` | Cache version v21, added login/admin to stale-while-revalidate |

---

## Session Notes (Feb 2, 2026 - Evening)

### Completed Tonight

#### Resources Page Accordion Layout Fix
**Problem:** Resource cards were displaying incorrectly - horizontal layout instead of vertical stacking.

**Root Cause:** CSS class conflict between generic `.collapsible` rule (line ~500) and `.resource-card.collapsible`. The generic rule applied `display: flex`, `justify-content: space-between`, and `:after` chevron to all collapsible elements, including the resource cards.

**Fix Applied:**
1. Added `display: block` to override inherited flex layout
2. Added `cursor: default` so card itself doesn't look clickable
3. Added `.resource-card.collapsible:after { content: none }` to hide duplicate chevron

#### Resources Page UI/UX Improvements
Enhanced the accordion card styling:
- **Spacing:** Added 12px margin between cards
- **Hover effect:** Subtle lift (translateY -2px) with stronger shadow
- **Expanded indicator:** Blue left border when card is open
- **Chevron button:** Pill-shaped background with hover highlight
- **Smooth animations:** max-height transition instead of display:none
- **Tactile feedback:** Scale-down on header click
- **Dark mode:** Matching styles with lighter blue accent
- **Mobile:** Adjusted padding for better touch targets

### Files Modified
| File | Changes |
|------|---------|
| `/resources/index.html` | Accordion CSS fix + UI/UX enhancements |

### Future Improvements to Consider
The accordion looks better but could be refined further:
- Category color-coding (different header gradients per card type?)
- Search/filter highlight animation
- Keyboard navigation (arrow keys to move between cards)
- "Expand all / Collapse all" button
- Remember expanded state in localStorage
- Subtle entry animation when page loads
- Icon variations instead of just emoji

---

## Known Issues To Fix (Feb 2, 2026)

### 1. Medication Search in Med Admin Panel
**Status:** ✅ FIXED (Feb 7, 2026)
**Root cause:** CSP `connect-src` directive was missing `https://rxnav.nlm.nih.gov`, silently blocking all fetch requests to the NIH RxNav drug lookup API.
**Fix:** Added `https://rxnav.nlm.nih.gov` to the CSP meta tag in `/app/index.html`.

### 2. Direct Messages Not Working
**Status:** Investigation complete - found likely cause
**Root cause:** DM requires valid Firebase UID for both sender and recipient. If `partnerUid` is empty/undefined, DM fails with "This user is not available for DMs yet" toast.

**Code location:** `app/index.html` line 3774-3778
```javascript
if (!currentUid || !partnerUid) {
    showToast('This user is not available for DMs yet...', 'warning');
    return;
}
```

**Why UIDs might be missing:**
- User registered before UID tracking was added
- User hasn't logged in since the UID-based system was implemented
- Presence data doesn't include UID for older sessions

**Proposed fixes:**
1. When user logs in, ensure their UID is stored in their profile
2. Fall back to email-based conversation ID if UID unavailable
3. Update presence to always include UID from `auth.currentUser.uid`

### 3. Online Users - Duplicates & No Timeout
**Status:** ✅ FIXED (Feb 2, 2026)

Fixed in presence system overhaul - see Session Notes below.

### 4. Session Timeout Question
**Status:** ✅ FIXED (Feb 2, 2026)

Fixed in presence system overhaul - see Session Notes below.

---

## Session Notes (Feb 2, 2026 - Late Night)

### Presence System Overhaul - COMPLETED

Implemented comprehensive presence system with status states, idle timeout, and deduplication.

#### Changes Made to All 4 Pages (`/app`, `/home`, `/community`, `/resources`):

**1. New Constants:**
```javascript
const IDLE_TIMEOUT = 10 * 60 * 1000;   // 10 minutes → Away
const LOGOUT_TIMEOUT = 30 * 60 * 1000; // 30 minutes → Logout
const ACTIVITY_DEBOUNCE = 30000;       // 30 seconds debounce
```

**2. New Presence Functions:**
- `setPresence(status)` - Uses `presenceRef.child(uid)` instead of `push()` for deduplication
- `updatePresenceStatus(status)` - Updates status without full rewrite
- `recordActivity()` - Debounced activity detection with idle/logout timers
- `initActivityTracking()` - Event listeners for mouse, keyboard, scroll, touch, visibility

**3. Updated Presence Listener:**
- Parses `status` field from presence data
- Sorts users: online first, then away, by name
- Shows count as "X online, Y away (click to see)"
- Renders colored status dots: green (#22c55e) for online, yellow (#eab308) for away

**4. Updated Logout Function:**
- Cleans presence before signing out
- Clears idle/logout timers

**5. Added CSS:**
```css
.status-online { background: #22c55e; }  /* Green */
.status-away { background: #eab308; }    /* Yellow */
.status-offline { background: #6b7280; } /* Gray */
.status-dot { width: 8px; height: 8px; border-radius: 50%; }
```

#### Key Behavior:
- Users show as **online** (green dot) when active
- After **10 min idle** → status changes to **away** (yellow dot)
- After **30 min total idle** → user is **logged out** automatically
- **Multiple tabs** show user only ONCE (UID-based key)
- Closing all tabs removes user (onDisconnect handler)
- Activity resets timers and returns away users to online

#### Firebase Path:
`chat/presence/{uid}` (was `chat/presence/{pushId}`)

#### New Data Structure:
```javascript
{
  user: "Christian",
  username: "chris@email.com",
  uid: "abc123",
  status: "online",  // "online" | "away"
  lastActive: 1706918400000
}
```

### Files Modified
| File | Changes |
|------|---------|
| `/app/index.html` | Full presence system implementation |
| `/home/index.html` | Presence system copy |
| `/community/index.html` | Presence system copy |
| `/resources/index.html` | Presence system copy (with chat-prefixed vars) |

---

## Future Upgrades to Consider

### High Priority
- [ ] **Firebase Cloud Function for stale presence cleanup** - Periodic cleanup of entries older than 1 hour (backup for failed onDisconnect)
- [x] **Warning before auto-logout** - ✅ COMPLETED (Feb 3, 2026) - Toast shown at 25 min warning logout in 5 minutes
- [ ] **Custom notification sounds** - Let users choose from different tones or upload their own

### Medium Priority
- [x] **Typing indicators** - ✅ COMPLETED (Feb 3, 2026) - Shows "User is typing..." in chat
- [ ] **Read receipts for DMs** - Show when messages have been read
- [ ] **User avatars/profile pictures** - Display in chat and presence list
- [ ] **Online user count in header** - Show green dot + count persistently

### Low Priority / Nice to Have
- [ ] **Custom status messages** - "In class", "Studying", "Do not disturb"
- [ ] **Invisible mode** - Appear offline while still using the app
- [ ] **Last seen timestamp** - "Last active 2 hours ago"
- [ ] **Push notifications** - Native mobile notifications when app is closed
- [ ] **Message reactions** - Emoji reactions to chat messages
- [ ] **Thread replies** - Reply to specific messages in chat

---

## Session Notes (Feb 3, 2026)

### APA Paper Generator - NEW FEATURE

Added a new APA 7th Edition paper generator accessible via the "More" menu on all pages.

#### Features:
- **Title Page Generator**: Collects paper title, author name, institution, course, instructor, and due date
- **Body Section**: Text area for paper content with proper paragraph formatting
- **Reference Generator**: Built-in tool to create properly formatted APA references for:
  - Journal articles
  - Books
  - Websites
  - Book chapters
- **Live Preview**: Shows how the paper will look with APA formatting
- **Word Export**: Exports to .docx format with:
  - 12pt Times New Roman font
  - Double spacing (480 twips)
  - 1-inch margins
  - 0.5-inch first-line paragraph indent
  - Hanging indent on references
  - Page numbers on body and reference pages
  - Proper title page formatting

#### Access Control:
- Only available to students (non-instructors)
- Instructors are redirected to `/home/` with an alert message
- Role check via Firebase `userProfiles/{uid}/role`
- APA menu link hidden for instructors on all pages

#### Implementation:
- Uses `docx` library (v8.2.2) for Word document generation
- Uses `FileSaver.js` for download functionality
- Firebase auth for role-based access control

### Files Modified/Created
| File | Changes |
|------|---------|
| `/apa/index.html` | **NEW** - Full APA generator page |
| `/home/index.html` | Added APA link to More menu + instructor check |
| `/app/index.html` | Added APA link to More menu + instructor check |
| `/community/index.html` | Added APA link to More menu + instructor check |
| `/resources/index.html` | Added APA link to More menu + instructor check |
| `CLAUDE.md` | Updated site structure + session notes |

### Key Functions in APA Page
| Function | Purpose |
|----------|---------|
| `switchTab(tabName)` | Navigate between Title/Body/References/Preview tabs |
| `selectRefType(type)` | Switch reference type form (journal/book/website/chapter) |
| `addReference(type)` | Parse form and add formatted reference to list |
| `sortReferences()` | Sort references alphabetically by author |
| `updatePreview()` | Render live preview of document |
| `exportToWord()` | Generate and download .docx file |
| `fetchCitationFromUrl()` | Fetch metadata from URL and auto-populate form |
| `formatAuthorsAPA(authors)` | Convert author array to APA format |
| `populateJournalForm(citation)` | Fill journal article form from citation data |
| `populateBookForm(citation)` | Fill book form from citation data |
| `populateChapterForm(citation)` | Fill book chapter form from citation data |
| `populateWebsiteForm(citation)` | Fill website form from citation data |

### APA Formatting Notes
- Title page: Centered, starts ~3 inches from top, includes all required student paper elements
- Body: First-line indent 0.5", double-spaced, left-aligned
- References: "References" centered and bold, hanging indent 0.5", alphabetized, double-spaced

### URL-Based Citation Auto-Fetch - NEW FEATURE

Added ability to paste a URL and automatically populate citation fields.

#### How It Works:
1. User pastes URL (DOI, PubMed, article link, etc.) into "Quick Add from URL" field
2. Clicks "Fetch Citation" button
3. System calls Wikipedia's Citoid API to extract metadata
4. Auto-detects source type (journal, book, chapter, website)
5. Populates the appropriate reference form with extracted data
6. User reviews/edits fields, then clicks "Add Reference"

#### Supported Sources:
- DOI links (`https://doi.org/10.xxxx/xxxxx`)
- PubMed articles
- Google Books / ISBN lookups
- News articles and blog posts
- Academic journal websites
- Most general web pages with proper metadata

#### API Used:
Wikipedia Citoid API: `https://en.wikipedia.org/api/rest_v1/data/citation/mediawiki/{url}`

#### Author Formatting:
The `formatAuthorsAPA()` function converts various author formats to APA style:
- Input: `[{firstName: "John", lastName: "Smith"}, {firstName: "Jane", lastName: "Doe"}]`
- Output: `"Smith, J., & Doe, J."`

### Typing Indicators - NEW FEATURE

Added real-time typing indicators to all chat-enabled pages.

#### How It Works:
- When a user starts typing, their typing status is written to Firebase `chat/typing/{channelId}/{uid}`
- Other users see "User is typing..." appear above the chat input
- Typing status auto-clears after 3 seconds of inactivity
- Status is cleared immediately when message is sent

#### Firebase Path:
`chat/typing/{channelId}/{uid}`

#### Data Structure:
```javascript
{
  user: "Display Name",
  timestamp: 1706918400000
}
```

#### Key Functions:
| Function | Purpose |
|----------|---------|
| `setTyping(channelId)` | Sets typing status in Firebase (called on input) |
| `clearTyping(channelId)` | Removes typing status from Firebase |
| `setupTypingListener(channelId)` | Listens for typing status changes and updates UI |

#### Display Logic:
- 1 user typing: "User is typing..."
- 2 users typing: "User1 and User2 are typing..."
- 3+ users typing: "Several people are typing..."

#### Files Modified:
| File | Changes |
|------|---------|
| `/app/index.html` | Added typing indicator HTML, JS functions, oninput handler |
| `/home/index.html` | Added typing indicator HTML, JS functions, oninput handler |
| `/community/index.html` | Added typing indicator HTML, JS functions, oninput handler |
| `/resources/index.html` | Added typing indicator HTML, JS functions (with prefixed vars) |

### Other Fixes This Session

#### 1. Direct Messages - Email Fallback
- Fixed DM not working when `partnerUid` is missing
- Added `getDMIdentifier(uid, email)` helper function
- Falls back to email-based conversation ID when UID unavailable
- Added `lookupUidByEmail()` to find UID from cached profiles

#### 2. Medication Search Fix
- Added null checks to drug search event listeners
- Added null check to `selectDrugInfo()` function
- Prevents silent failures when elements are not found

#### 3. Auto-Logout Warning Toast
- Shows toast warning at 25 minutes of inactivity
- Message: "You will be logged out in 5 minutes due to inactivity..."
- Toast displays for 10 seconds with warning style

---

## Session Notes (Feb 5, 2026)

### Major Redesign: Chat/AI Pages + H2T Enhancements + Global Branding + Resources Redesign

This session implemented a comprehensive redesign with three major parts plus a bonus resources page update.

### Completed This Session

#### 1. Global Branding (All Pages)
Added consistent branding across all 10 pages (8 existing + 2 new):
- **Favicon**: Created `/favicon.png` - Medical equipment icon with heart, stethoscope, syringe (1024×1024)
- **Logo**: Created `/logo.png` - Full "BendBSN.com - FOR FUTURE NURSES" branding (1024×1024)
- **Site Header**: Added to all pages with logo linking to home
  - CSS: `.site-header { display:flex; align-items:center; padding:12px 20px; background:#0f172a; }`
  - Logo height: 38px, auto width
- **Hero Logo**: Added large logo to login page

Files modified: All HTML pages

#### 2. H2T Assessment Enhancements (`/app/index.html`)
Replaced inline forms with structured collapsible panels:

**PHQ-9 Depression Screening Panel**
- Pink gradient (`#fce4ec` → `#f8bbd0`), border `#e91e63`
- 9-question scoring (0-3 scale), auto-calculates total with severity
- Save for Export / Insert Now buttons

**GAD-7 Anxiety Screening Panel**
- Purple gradient (`#ede7f6` → `#d1c4e9`), border `#7c4dff`
- 7-question scoring, same save/insert pattern

**Lines/Drains/Airways Structured Panel**
- Orange gradient (`#fff3e0` → `#ffe0b2`), border `#ff9800`
- Structured fields: Type (dropdown with optgroups), Location, Size, Status, Output, Dressing, Notes
- Hidden textarea maintained for export compatibility

**New JavaScript Functions**:
- `savedScreenings[]` and `savedLinesDA[]` arrays
- `saveScreening()`, `insertScreening()`, `renderSavedScreenings()`, `removeSavedScreening()`, `clearSavedScreenings()`
- `saveLine()`, `insertLine()`, `renderSavedLines()`, `removeSavedLine()`, `clearSavedLines()`
- Export integration in `generatePDF()` and `generateWord()`

#### 3. Chat & AI as Dedicated Pages

**Created `/chat/index.html`** (2,675 lines)
- Full-page Slack-style chat with left sidebar (180px)
- Channels list, DM list, online users
- Mobile: sidebar overlay on <600px width
- All functionality: channels, DMs, typing indicators, @mentions, admin commands, notifications, presence

**Created `/ai/index.html`** (706 lines)
- Full-page AI nursing assistant
- Quick actions: Drug Info, Care Plan, NCLEX Q, Labs
- Conversation history (last 20 exchanges)
- Google Apps Script API integration

**Updated Bottom Toolbar** (All Pages)
- Expanded to 7 items: Home, RN Notes, **Chat**, **AI**, Community, Resources, More
- Chat & AI open in new tabs
- Reduced padding: `6px 8px` for mobile fit
- Cross-tab badge synchronization

**Removed Floating Widgets**
- Removed ~6,400 lines of inline chat/AI code from 4 pages
- File size reductions: home (-68%), app (-33%), community (-54%), resources (-41%)
- Preserved: announcements, presence, session tracking, toasts, theme, lock, logout

**Service Worker**: Updated to v15, added chat/ai pages to cache

#### 4. Resources Page Redesign (`/resources/index.html`)

**Page Container**: max-width 1200px, padding 24px

**Warning Banners**: Slimmer (10px padding, 13px font), dismissible with localStorage

**Resource Navigator**: Padding 20px, chip gap 10px, better hover states

**Accordion Cards**:
- Margin 16px, subtle borders/backgrounds, stronger shadows
- Headers: 14px padding, subtle backgrounds, circular expand button (32px)
- Content: 18px padding, line-height 1.6, top border divider
- Dark mode: enhanced styling with rgba colors

**All functionality preserved**: search, filters, calculators, drug lookup, timers, references, etc.

### Files Created/Modified

| File | Status | Lines | Notes |
|------|--------|-------|-------|
| `/favicon.png` | Created | - | 1024×1024 medical icon |
| `/logo.png` | Created | - | 1024×1024 branding logo |
| `/chat/index.html` | Created | 2,675 | Full-page chat |
| `/ai/index.html` | Created | 706 | Full-page AI assistant |
| `/home/index.html` | Modified | 1,028 | Widgets removed, branding added |
| `/app/index.html` | Modified | 5,022 | H2T panels, widgets removed |
| `/community/index.html` | Modified | 1,872 | Widgets removed |
| `/resources/index.html` | Modified | 3,175 | Widgets removed, redesigned |
| `/apa/index.html` | Modified | - | Branding + toolbar |
| `/labsched/index.html` | Modified | - | Branding + toolbar |
| `/admin/index.html` | Modified | - | Branding + toolbar |
| `/index.html` | Modified | - | Branding + hero logo |
| `/sw.js` | Modified | - | v15, chat/ai cached |

### Deployment
- Commits: `533deff`, `7e1aad7`, `4ef268f`, `40b3e18`, `0249594`
- Service worker: v15
- Total code removed: ~6,400 lines
- Total code added: ~3,500 lines
- Net change: -2,900 lines

### Key Technical Notes
- Static HTML site - no shared templates, branding added to each page individually
- Firebase inline code required (not external files) for timing/initialization
- Cross-tab badges use localStorage events for synchronization
- Collapsible panels use shared `togglePanel()` function
- Export integration maintains backward compatibility
- All ARIA labels and keyboard navigation preserved
- Dark mode fully supported across all new features

---

## Session Notes (Feb 7, 2026)

### UX Polish: Modal System, Input Validation, Offline Banner, Print Styles

Comprehensive UX improvement pass across the entire app.

### Completed This Session

#### 1. Shared Confirm/Prompt Modal System
Added reusable modal functions to `shared/header.js` (available on all 11 pages):

**`showConfirmModal(title, message, onConfirm, options)`**
- Options: `{ confirmText, cancelText, danger }` — `danger: true` shows red confirm button
- Overlay click, ESC key, and Cancel button all close the modal
- ARIA `role="dialog"`, `aria-modal="true"`, focus management

**`showPromptModal(title, message, onSubmit, options)`**
- Options: `{ submitText, cancelText, defaultValue, placeholder }`
- Text input with Enter-to-submit support
- Used for admin ban reason input

**CSS** added to `shared/header.css`:
- `.bsn-modal-overlay`, `.bsn-confirm-modal`, `.bsn-modal-btns`
- `.bsn-btn-cancel`, `.bsn-btn-confirm`, `.bsn-btn-danger`
- `.bsn-modal-input` for prompt modals
- Dark mode overrides via `[data-theme="dark"]`
- Fade-in and slide-in animations

#### 2. Replaced All alert()/confirm()/prompt() Calls
**38 total replacements** across 5 files — zero remaining native dialogs:

| File | Replacements | Details |
|------|-------------|---------|
| `admin/index.html` | 22 | 20 confirms, 1 prompt→showPromptModal, 1 confirm-to-variable |
| `app/index.html` | 11 | All confirm guards converted to callbacks |
| `apa/index.html` | 3 | 1 alert→showToast, 2 confirms |
| `clinical/index.html` | 3 | 1 alert→showToast, 2 confirms |
| `labsched/index.html` | 2 | 1 alert→showToast, 1 confirm (+ added showToast function) |

**Key patterns used:**
- `alert()` → `showToast(msg, 'warning')`
- `if (!confirm(msg)) return` → `showConfirmModal(title, msg, function() { ...rest of function... })`
- Chained double-confirms → nested `showConfirmModal` in first callback
- `prompt()` → `showPromptModal()` with `defaultValue`
- `danger: true` for all destructive actions (delete, clear, kick)
- `async function()` callbacks where `await` is needed

#### 3. Auto-Save Drafts Enhanced
The existing auto-save system was enhanced with:
- **`beforeunload` event**: Saves draft when tab is closed/refreshed
- **30-second interval**: Periodic backup save via `setInterval(saveDraft, 30000)`
- **Restore toast**: On page load, instead of silently restoring, shows an info toast with "Restore Draft" action button (auto-dismisses after 15 seconds)
- Extracted `restoreDraftFields()` as a standalone function for the toast button

#### 4. Vital Signs Number Validation
Changed 7 input fields in Quick Vitals Entry from `type="text"` to `type="number"`:

| Field | ID | min | max | step | inputmode |
|-------|-----|-----|-----|------|-----------|
| BP Systolic | `vsBpSys` | 40 | 300 | 1 | numeric |
| BP Diastolic | `vsBpDia` | 20 | 200 | 1 | numeric |
| Heart Rate | `vsHr` | 20 | 250 | 1 | numeric |
| Respiratory Rate | `vsRr` | 4 | 60 | 1 | numeric |
| Temperature | `vsTemp` | 90 | 110 | 0.1 | decimal |
| O2 Saturation | `vsO2` | 50 | 100 | 1 | numeric |
| Pain Scale | `vsPain` | 0 | 10 | 1 | numeric |

#### 5. Offline Detection Banner
Added to `shared/header.js` — auto-injected on all 11 pages:
- Fixed yellow banner at top: "You're offline — changes may not save"
- CSS class `.bsn-offline-banner` with `.visible` toggle
- Listens to `window.online`/`window.offline` events
- Auto-dismisses when back online with "Back online" success toast
- z-index: 10003 (above modals)

#### 6. Mobile Viewport Height Fix (100dvh)
Added `min-height: 100dvh` fallback to 9 pages:
- `index.html`, `home/`, `app/`, `community/`, `resources/`, `admin/`, `apa/`, `clinical/`, `labsched/`
- Pattern: `min-height: 100vh; min-height: 100dvh;` (old browsers get vh, modern get dvh)
- Chat and AI pages don't use `min-height` so were skipped

#### 7. Print Stylesheet (`/app/index.html`)
Added `@media print` rules:
- Hides: bottom toolbar, header, toasts, modals, chat/AI widgets, buttons, warning/info boxes, note type selector
- Sets: white background, black text, no shadows/gradients/border-radius
- Optimizes: form containers full-width, textareas auto-height, panels with simple borders

#### 8. Service Worker Cache Bump
- `CACHE_VERSION` changed from `'v20'` to `'v21'` in `sw.js`

### Files Modified

| File | Changes |
|------|---------|
| `/shared/header.js` | +180 lines: showConfirmModal, showPromptModal, offline banner |
| `/shared/header.css` | +165 lines: modal CSS, dark mode, offline banner CSS |
| `/admin/index.html` | 22 dialog replacements, 100dvh |
| `/app/index.html` | 11 dialog replacements, vital signs validation, 100dvh, print CSS, auto-save enhancements |
| `/apa/index.html` | 3 dialog replacements, 100dvh |
| `/clinical/index.html` | 3 dialog replacements, 100dvh |
| `/labsched/index.html` | 2 dialog replacements, added showToast, 100dvh |
| `/community/index.html` | 100dvh |
| `/home/index.html` | 100dvh |
| `/resources/index.html` | 100dvh |
| `/index.html` | 100dvh |
| `/sw.js` | v20 → v21 |
| `CLAUDE.md` | Updated docs |

### Deployment
- Commit: `9336622`
- Service worker: v21
- 13 files changed, +757 / -285 lines

---

## Session Notes (Feb 12, 2026)

### Credentials Dropdown Update

#### Change
Replaced single "Student RN" credential option with Student Nurse year levels:
- **Dropdown labels**: SN1, SN2, SN3, SN4 (short form for quick selection)
- **Export values**: "Student Nurse Year 1" through "Student Nurse Year 4" (full form in PDF/Word/text output)
- Kept existing RN, BSN RN, and LPN options

#### How It Works
- Dropdown `<option value="Student Nurse Year X">SNX</option>` — display text is short, value is full
- All export code (`getFormData()` → `d.credentials`) automatically uses the full value
- No changes needed to PDF, Word, or text export functions

### Files Modified
| File | Changes |
|------|---------|
| `/app/index.html` | Credentials dropdown: replaced "Student RN" with SN1-SN4 year options |
| `/sw.js` | Cache version v25 → v26 |

### Deployment
- Commit: `3b4a525`
- Service worker: v26

### AI Assistant CSP Fix

#### Problem
AI nursing assistant returned "Sorry, I could not connect to the AI service" — the `fetch()` threw a network error (caught in catch block).

#### Root Cause
The Google Apps Script endpoint (`script.google.com`) returns a 302 redirect to `script.googleusercontent.com` to serve the response. The CSP `connect-src` directive only allowed `script.google.com`, so the browser blocked the redirected request to `script.googleusercontent.com`.

Same class of bug as the Feb 7 RxNav medication search fix (missing CSP domain).

#### Fix
Added `https://script.googleusercontent.com` to CSP `connect-src` in `/ai/index.html`.

### Files Modified
| File | Changes |
|------|---------|
| `/ai/index.html` | Added `script.googleusercontent.com` to CSP `connect-src` |
| `/sw.js` | Cache version v26 → v27 |

### Deployment
- Commit: `e0cc300`
- Service worker: v27

### WNL→WDL, Vitals Enhancements, H2T Assessment Overhaul

#### WNL → WDL (Within Defined Limits)
Replaced all instances of "WNL" / "Within normal limits" with "WDL" / "Within defined limits":
- Smart phrase shortcode `.wnl` → `.wdl`
- 6 quick-fill buttons in H2T (Hair/Scalp, Thyroid, RA/SpO2, Voiding, Color, Hair distribution)
- Resources page abbreviation reference card

#### Temperature °F/°C Toggle
- Added toggle button next to temp field that switches between °F and °C
- Auto-converts current value when toggling
- **Exports always as °C** (converts from F if entered in F)
- State tracked via `tempUnit` variable, conversion via `getTempCelsius()`

#### Weight Field (lbs/kg Toggle)
- Added weight input to Quick Vitals panel with lbs/kg toggle button
- Auto-converts current value when toggling
- **Exports always as kg** (converts from lbs if entered in lbs)
- State tracked via `weightUnit` variable

#### Height Field
- Added height input (inches) to Quick Vitals panel
- Included in Insert Now and Save for Export flows

#### New H2T Sections
- **Upper Extremities**: Brachial/Radial pulses, hair distribution, sensation, temp vs trunk, cap refill, grip (equal/strong), muscle strength, ROM (active/passive)
- **Lower Extremities**: Femoral/Popliteal/Posterior Tibial/Dorsalis Pedis pulses, hair distribution, edema, sensation, temp vs trunk, cap refill, muscle strength, ROM (active/passive)
- Both sections registered in save/load, section-jump, and PDF/Word export arrays

#### Enhanced Existing H2T Sections
- **Mental Status**: Added LOC options (Drowsy, Lethargic, Stuporous) + Smoker/Non-smoker quick-fills
- **HEENT**: Added Stick Out Tongue, Facial Sensation, Hearing Intact, Smell Intact
- **Neurological**: Added Gag Reflex (CN IX), Swallow Intact (CN X), Voice Clear (CN X), Shoulder Shrug (CN XI), Head Turn (CN XI)
- **Cardiovascular**: Added No Arrhythmia, Posterior Tibial, Dorsalis Pedis, Femoral, Popliteal pulse quick-fills
- **Respiratory**: Added Skin Turgor (Clavicle) quick-fill
- **Pain/Comfort**: Added Location, Duration, Characteristics, Precipitating Factors, Non-verbal Cues, Better With, Worse With, No Sleep Impact quick-fills

#### Cranial Nerves Coverage (All CN I-XII)
| CN | Name | Location | Quick-fill |
|----|------|----------|------------|
| I | Olfactory | HEENT | Smell intact |
| II | Optic | HEENT | PERRLA |
| III | Oculomotor | HEENT | EOM intact, PERRLA |
| IV | Trochlear | HEENT | EOM intact |
| V | Trigeminal | HEENT | Facial sensation |
| VI | Abducens | HEENT | EOM intact, No nystagmus |
| VII | Facial | HEENT | Smile symmetric |
| VIII | Vestibulocochlear | HEENT | Hearing intact |
| IX | Glossopharyngeal | Neuro | Gag reflex |
| X | Vagus | Neuro | Swallow intact, Voice clear |
| XI | Spinal Accessory | Neuro | Shoulder shrug, Head turn |
| XII | Hypoglossal | HEENT | Tongue midline, Stick out tongue |

#### Key Functions Added/Modified
| Function | Purpose |
|----------|---------|
| `toggleTempUnit()` | Switch °F↔°C with auto-conversion |
| `toggleWeightUnit()` | Switch lbs↔kg with auto-conversion |
| `getTempCelsius(val)` | Convert entered temp to °C for export |
| `insertVitals()` | Updated: includes weight (kg), height (in), temp (°C) |
| `saveVitals()` | Updated: includes weight (kg), height (in), temp (°C) |

#### New HTML Element IDs
| ID | Type | Purpose |
|----|------|---------|
| `vsTempUnitLabel` | span | Shows current temp unit (°F/°C) |
| `vsTempToggle` | button | Toggle temp unit |
| `vsWeight` | input | Weight entry |
| `vsWeightUnitLabel` | span | Shows current weight unit (lbs/kg) |
| `vsWeightToggle` | button | Toggle weight unit |
| `vsHeight` | input | Height entry (inches) |
| `h2tUpperExt` | textarea | Upper Extremities H2T section |
| `h2tLowerExt` | textarea | Lower Extremities H2T section |

### Files Modified
| File | Changes |
|------|---------|
| `/app/index.html` | WNL→WDL, temp/weight/height fields + toggles, new H2T sections, enhanced quick-fills, cranial nerves |
| `/resources/index.html` | WNL→WDL in abbreviation reference |
| `/sw.js` | Cache version v27 → v28 |

### Deployment
- Commit: `c4ebafc`
- Service worker: v28

### PHQ-9 & GAD-7 Full Question Text

Updated both screening panels with the complete validated question wording patients are actually asked:
- Added preamble: *"Over the last 2 weeks, how often have you been bothered by the following?"*
- Added scoring legend: 0 = Not at all, 1 = Several days, 2 = More than half the days, 3 = Nearly every day
- Replaced abbreviated labels with full question text (e.g., "Psychomotor changes" → full description)
- Added severity reference bars inline

### 5 New Screening Tools

Added C-SSRS, CAGE, Morse Fall Scale, Braden Scale, and CAM as collapsible panels in the Mental Health/Screenings section.

#### C-SSRS (Columbia Suicide Severity Rating Scale)
- 6 yes/no triage questions asked directly to patient
- Triage levels: Negative → Low Risk → Moderate Risk → High Risk → Behavioral Risk
- Red theme (`#d32f2f`)

#### CAGE (Alcohol Screening)
- 4 yes/no questions using C-A-G-E mnemonic (Cut down, Annoyed, Guilty, Eye-opener)
- Score 0-4; >=2 = clinically significant
- Orange theme (`#ff8f00`)

#### Morse Fall Scale
- 6 items with weighted scores (history of falling, secondary dx, ambulatory aid, IV/heplock, gait, mental status)
- Score 0-125: Low (<25), Moderate (25-44), High (45+)
- Green theme (`#43a047`)

#### Braden Scale (Pressure Injury Risk)
- 6 subscales: Sensory Perception, Moisture, Activity, Mobility, Nutrition, Friction & Shear
- Score 6-23 (lower = higher risk): No risk (19-23), Mild (15-18), Moderate (13-14), High (10-12), Very high (≤9)
- Blue theme (`#1976d2`)

#### CAM (Confusion Assessment Method)
- 4 features: Acute Onset, Inattention, Disorganized Thinking, Altered LOC
- Positive = Feature 1 + Feature 2 + (Feature 3 OR Feature 4) → Delirium likely
- Purple theme (`#8e24aa`)

#### Screening System Refactoring
- `getScreeningMeta()` returns lazy function references (avoids forward-reference issues)
- `getScreeningData(type)` generic handler for all 7 screening types
- All types use consistent `--` default options for proper empty-state detection
- `hasScreeningResponses(prefix, count)` works for all tools
- `renderSavedScreenings(type)` uses capitalized type for element ID lookup (e.g., `savedMorseList`)

#### All Tools Support
- **Save for Export** / **Insert Now** buttons (same pattern as PHQ-9/GAD-7)
- **Save/Load** document persistence (all select values)
- **PDF & Word export** via shared `savedScreenings` array
- **MH Summary** insert via `getScreeningSummary()`
- **Dark mode** CSS for all panels
- **Clear Form** resets all tools

#### Key Functions Added
| Function | Purpose |
|----------|---------|
| `getScreeningMeta()` | Returns metadata object with lazy function refs for all 7 tools |
| `getScreeningData(type)` | Generic handler returning label, total, severity, display text |
| `getCssrsResult()` | Evaluate C-SSRS triage level from yes/no answers |
| `updateCssrsResult()` | Update C-SSRS result display |
| `getCageTotal()` | Count "yes" answers for CAGE |
| `getCageSeverity(score)` | CAGE interpretation |
| `updateCageScore()` | Update CAGE score display |
| `getMorseTotal()` | Sum weighted Morse items |
| `getMorseSeverity(score)` | Morse risk level |
| `updateMorseScore()` | Update Morse score display |
| `getBradenTotal()` | Sum Braden subscales |
| `getBradenSeverity(score)` | Braden risk level |
| `updateBradenScore()` | Update Braden score display |
| `getCamResult()` | Evaluate CAM algorithm (F1+F2+(F3 or F4)) |
| `updateCamResult()` | Update CAM result display |

### Files Modified
| File | Changes |
|------|---------|
| `/app/index.html` | PHQ-9/GAD-7 full text, 5 new screening panels, refactored screening system |
| `/sw.js` | Cache version v28 → v29 |

### Deployment
- Commit: `6f55977`
- Service worker: v29
