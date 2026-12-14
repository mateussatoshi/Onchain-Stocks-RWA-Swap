<?php
/* OPTIONAL: only required for the Portfolio synchronized across devices (pf-sync.php / pf-public.php).
   Without MySQL, the Portfolio still works, but data is stored only in the browser.
   Copy this file to pf-config.php (ignored by git) and fill in the credentials. Tables are created automatically. */
define('DB_DSN',  'mysql:host=localhost;dbname=YOUR_DATABASE;charset=utf8mb4');
define('DB_USER', 'YOUR_USERNAME');
define('DB_PASS', 'YOUR_PASSWORD');
// Origins allowed to call this PHP file from another address (only for testing with Live Server).
define('PF_ORIGINS', ['http://127.0.0.1:5500', 'http://localhost:5500']);