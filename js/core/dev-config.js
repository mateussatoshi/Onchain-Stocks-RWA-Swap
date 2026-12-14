// PHP API address used by the front end.
//
// Default (nothing to change):
//   - XAMPP, run.sh or hosting: uses the php/ folder of this project.
//   - Live Server (port 5500): uses our hosted API, so PHP and XAMPP
//     are not required.
const HOSTED_API = "https://mediumblue-dog-387714.hostingersite.com"; // use "" for own hosting, or "https://mediumblue-dog-387714.hostingersite.com" for our hosted API
const LOCAL_API = location.pathname.replace(/\/[^\/]*$/, "");

window.ONSHARE_API_BASE = location.port === "5500" ? HOSTED_API : LOCAL_API;
window.PF_SYNC_URL = window.ONSHARE_API_BASE + "/php/pf-sync.php";
window.PF_PUBLIC_URL = window.ONSHARE_API_BASE + "/php/pf-public.php";