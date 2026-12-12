import {cabinetDocument} from "./cloud-cabinet-ui.mjs";
// The route and static module need to be wired in a closed candidate first.
export function liveShelfPage(actor){
 return cabinetDocument("Живая витрина",`<h1>Прямо сейчас</h1><p>Готовые букеты в магазине. Фото, цена — и на витрину.</p>
 <section class="fl-card"><form id="live-form">
 <p><label>Снять букет <input id="live-camera" type="file" accept="image/*" capture="environment"></label></p>
 <p><label>Или выбрать фото <input id="live-file" type="file" accept="image/*"></label></p>
 <img id="live-preview" alt="Предпросмотр букета" hidden width="240">
 <p><label>Название <input id="live-name" required maxlength="100" placeholder="Например, Зимняя нежность"></label></p>
 <p><label>Цена, ₽ <input id="live-price" type="number" required min="1" max="100000" step="1" inputmode="numeric"></label></p>
 <p><label>Количество <input id="live-quantity" type="number" required min="1" max="30" step="1" value="1" inputmode="numeric"></label></p>
 <button type="submit" id="live-publish">Опубликовать на витрине</button>
 <p id="live-status" role="status" aria-live="polite"></p></form></section>
 <h2>Готовые букеты</h2><p id="live-list-status" role="status"></p><section id="live-list"></section>
 <script type="module" src="/cabinet/live-shelf/client.mjs"></script>`,{role:actor.role,current:"/cabinet/live-shelf"});
}
