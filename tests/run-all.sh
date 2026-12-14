#!/usr/bin/env bash
# Roda todos os testes offline. Sai com código 1 se algum falhar.
cd "$(dirname "$0")/.."
rc=0
php tests/test_multi.php          || rc=1
php tests/test_pricescall_cfg.php || rc=1
php tests/test_history.php        || rc=1
node tests/test_nyse.js | grep -v '^PASS' ; [ "${PIPESTATUS[0]}" -eq 0 ] && echo "PASS  nyse (16 casos)" || rc=1
node tests/test_market_dom.js | grep -v '^PASS' ; [ "${PIPESTATUS[0]}" -eq 0 ] || rc=1
[ -d tests/evm-local/node_modules ] && (cd tests/evm-local && npm test) || echo "SKIP  evm-local (rode: cd tests/evm-local && npm install)"
rm -rf php/pricescall_data
exit $rc
