// Cloud Functions entrypoint index.handler. Keep this function private to IAM.
exports.handler = async function (event) {
  const [{probeMaxTls, safeMaxCode, trustStoreInfo}, {MAX_ORIGIN, requestMax}] = await Promise.all([
    import("./diagnose-max-tls.mjs"), import("./max-tls.mjs")
  ]);
  const mode = event?.mode;
  if (!["tls", "identity", "send"].includes(mode)) return {ok:false, code:"INVALID_MODE"};

  const tls = await probeMaxTls();
  const result = {ok:Boolean(tls.trust), trustStores:trustStoreInfo(), tls};
  if (!result.ok || mode === "tls") return result;

  const token = process.env.FLOWERA_BOT_TOKEN;
  const owners = (process.env.FLOWERA_ORDER_OWNER_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (!token || /\s/.test(token)) return {...result, ok:false, code:"INVALID_BOT_CREDENTIAL"};
  if (mode === "send" && (event.confirm !== "SEND FLOWERA TEST" ||
      owners.length !== 1 || !/^[1-9]\d{0,15}$/.test(owners[0]) || !Number.isSafeInteger(Number(owners[0])))) {
    return {...result, ok:false, code:"SINGLE_OWNER_AND_SEND_CONFIRMATION_REQUIRED"};
  }

  const headers = {Authorization:token};
  try {
    const identity = await requestMax(new URL("/me", MAX_ORIGIN), {
      trust:tls.trust, headers, signal:AbortSignal.timeout(6000)
    });
    const bot = await identity.json().catch(() => ({}));
    const brand = [bot?.name, bot?.first_name, bot?.username].some(value =>
      typeof value === "string" && /flowera/i.test(value));
    result.identity = {status:identity.status, code:identity.ok ? null : safeMaxCode(bot?.code, "UNRECOGNIZED_ERROR"),
      flowera:identity.ok && bot?.is_bot === true && brand};
    if (!result.identity.flowera || mode === "identity") return {...result, ok:result.identity.flowera};

    const url = new URL("/messages", MAX_ORIGIN);
    url.searchParams.set("user_id", owners[0]);
    url.searchParams.set("disable_link_preview", "true");
    const response = await requestMax(url, {
      method:"POST", trust:tls.trust, headers:{...headers, "Content-Type":"application/json"},
      body:JSON.stringify({text:"Flowera: проверка уведомлений MAX. Это тестовое сообщение без заказа."}),
      signal:AbortSignal.timeout(6000)
    });
    const data = await response.json().catch(() => ({}));
    const message = data?.message;
    const destination = message?.recipient?.user_id;
    const accepted = response.ok && typeof message?.body?.mid === "string" && Boolean(message.body.mid)
      && (destination == null || String(destination) === owners[0]);
    return {...result, ok:accepted, message:{status:response.status, accepted,
      code:accepted ? null : safeMaxCode(data?.code, response.ok ? "MISSING_RECEIPT" : "UNRECOGNIZED_ERROR")}};
  } catch (error) {
    return {...result, ok:false, code:safeMaxCode(error?.code, "NETWORK_ERROR")};
  }
};
