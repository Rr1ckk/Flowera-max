# Private YDB finance storage (candidate, not yet migrated)

Two new tables only: finance_days (one record per Ulyanovsk date), finance_audit (append-only previous and new record). The adapter is not wired into the live cabinet. Test fixtures are synthetic; no real financial records in GitHub.

The production transaction runner must bind all supplied parameters as Utf8 and return both native result sets only after one successful serializable read-write commit. Verify schema types and SQL with the actual YDB SDK against an isolated test database before enabling. Recheck the active, unexpired password session and current role in each transaction. A stale version must never overwrite a newer record. Version 0 means create; versions 1+ mean update. Keep the audit table protected with the same permissions as the ledger. No unauthenticated financial route, no browser storage, no automatic migration on page load.

Next: inspect current cloud baseline, review backup/restore and costs, run isolated transaction checks, apply additive migration after verified access, integrate owner/founder UI. No new service or storage of bank credentials.


## Подключение основателя

Подготовленный пакет использует отдельную запись `founder` с ролью владельца. Первичный аккаунт `owner` сохраняется. Создать второй вход может только первичный владелец в разделе сотрудников, вводя пароль через закрытую форму кабинета. Оператор и CI не получают пароль в переменных, аргументах или журналах.

Для включения нужны две таблицы из `financeSchema` и закрытые кабинетные маршруты `/cabinet/finance` и `/cabinet/staff`. Маршрут заказов витрины `/api/orders` можно оставить закрытым. Финансовый адаптер повторно проверяет роль и активность сессии в транзакции. Флористы к финансам доступа не имеют.

Владелец привязывает MAX ID активного флориста в кабинете. Привязка хранится в существующей закрытой таблице идентичностей с уникальным ключом, изменения записываются в журнал сотрудников. Клиенту MAX ID из базы не возвращается. Токен бота остаётся в Lockbox.
