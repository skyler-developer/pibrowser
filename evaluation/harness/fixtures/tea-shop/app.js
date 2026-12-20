const drinks = [
  { name: "桂花乌龙", desc: "高山乌龙窨入桂花，清甜回甘。", price: 22 },
  { name: "白桃乌龙", desc: "白桃果香与乌龙茶底，冷热皆宜。", price: 18 },
  { name: "黑糖姜茶", desc: "老姜与黑糖慢煮，暖胃驱寒。", price: 15 },
  { name: "奶香厚乳红茶", desc: "滇红配厚乳，茶香浓郁。", price: 24 },
  { name: "茉莉绿茶", desc: "茉莉花香清爽，低咖啡因。", price: 16 },
  { name: "烤栗子拿铁", desc: "栗子泥与浓缩咖啡，冬季限定。", price: 26 }
];

let onlyCheap = false;

function renderMenu() {
  const grid = document.getElementById("menu");
  const list = onlyCheap ? drinks.filter((d) => d.price <= 20) : drinks;
  grid.innerHTML = list.length
    ? list
        .map((d) => `<article class="card"><h3>${d.name}</h3><p>${d.desc}</p><div class="price">¥${d.price}</div></article>`)
        .join("")
    : '<p class="menu-empty">暂无符合条件的饮品。</p>';
}

const toggle = document.getElementById("filter-toggle");
toggle.addEventListener("click", () => {
  onlyCheap = !onlyCheap;
  toggle.classList.toggle("active", onlyCheap);
  toggle.setAttribute("aria-pressed", String(onlyCheap));
  renderMenu();
});

renderMenu();
