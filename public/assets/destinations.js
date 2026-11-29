/* Destination photos used on the landing page and in the planner.
   Every photo is from Wikimedia Commons; author and licence are shown in the photo credits. */
(function () {
  const C = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
  const D = [
    // key, name, country, lat, lon, cc, commons path, author, licence
    ['lisbon', 'Lisbon', 'Portugal', 38.7223, -9.1393, 'PT', '4/41/Lisbon_%2836831596786%29_%28cropped%29.jpg', 'Deensel', 'CC BY 2.0'],
    ['rome', 'Rome', 'Italy', 41.9028, 12.4964, 'IT', 'd/de/Colosseo_2020.jpg', 'FeaturedPics', 'CC BY-SA 4.0'],
    ['paris', 'Paris', 'France', 48.8566, 2.3522, 'FR', '4/4b/La_Tour_Eiffel_vue_de_la_Tour_Saint-Jacques%2C_Paris_ao%C3%BBt_2014_%282%29.jpg', 'Yann Caradec', 'CC BY-SA 2.0'],
    ['barcelona', 'Barcelona', 'Spain', 41.3874, 2.1686, 'ES', '3/33/Parc_guell_-_panoramio.jpg', 'essetefano', 'CC BY 3.0'],
    ['santorini', 'Santorini', 'Greece', 36.4166, 25.4318, 'GR', '3/37/Oia_sunset_-_panoramio_%282%29.jpg', 'TomasEE', 'CC BY 3.0'],
    ['kyoto', 'Kyoto', 'Japan', 35.0116, 135.7681, 'JP', '0/0e/Torii_path_with_lantern_at_Fushimi_Inari_Taisha_Shrine%2C_Kyoto%2C_Japan.jpg', 'Basile Morin', 'CC BY-SA 4.0'],
    ['istanbul', 'Istanbul', 'Turkey', 41.0082, 28.9784, 'TR', '4/4a/Hagia_Sophia_%28228968325%29.jpeg', 'Adli Wahid', 'CC BY-SA 3.0'],
    ['prague', 'Prague', 'Czechia', 50.0755, 14.4378, 'CZ', '2/22/Prague_07-2016_view_from_Lesser_Town_Tower_of_Charles_Bridge_img3.jpg', 'A.Savin', 'FAL'],
    ['vienna', 'Vienna', 'Austria', 48.2082, 16.3738, 'AT', 'c/c9/Wien_-_Schloss_Sch%C3%B6nbrunn.JPG', 'C.Stadler/Bwag', 'CC BY-SA 4.0'],
    ['athens', 'Athens', 'Greece', 37.9838, 23.7275, 'GR', '2/2c/1029_Acropolis_of_Athens_in_Greece_at_night_Photo_by_Giles_Laurent.jpg', 'Giles Laurent', 'CC BY-SA 4.0'],
    ['dubrovnik', 'Dubrovnik', 'Croatia', 42.6507, 18.0944, 'HR', '6/67/The_walls_of_the_fortress_and_View_of_the_old_city._panorama.jpg', 'Zysko serhii', 'CC BY-SA 4.0'],
    ['venice', 'Venice', 'Italy', 45.4408, 12.3155, 'IT', '5/51/View_of_the_Grand_Canal_from_Rialto_to_Ca%27Foscari.jpg', 'Didier Descouens', 'CC BY-SA 4.0'],
    ['budapest', 'Budapest', 'Hungary', 47.4979, 19.0402, 'HU', '9/99/Hungarian_Parliament_Building_from_across_the_Danube%2C_2025-01-11.jpg', 'Kilyann Le Hen', 'CC BY 4.0'],
    ['london', 'London', 'United Kingdom', 51.5072, -0.1276, 'GB', '5/59/Tower_Bridge_at_Dawn.jpg', 'Fuzzypiggy', 'CC BY-SA 3.0'],
    ['amsterdam', 'Amsterdam', 'Netherlands', 52.3676, 4.9041, 'NL', 'e/ea/Keizersgracht_Jul_2019.jpg', 'JayAmber', 'CC BY-SA 4.0'],
    ['porto', 'Porto', 'Portugal', 41.1579, -8.6291, 'PT', 'e/e5/Puente_Don_Luis_I%2C_Oporto%2C_Portugal%2C_2012-05-09%2C_DD_13.JPG', 'Diego Delso', 'CC BY-SA 3.0'],
    ['sofia', 'Sofia', 'Bulgaria', 42.6977, 23.3219, 'BG', 'c/c0/Catedral_de_Alejandro_Nevski_--_2019_--_Sof%C3%ADa%2C_Bulgaria.jpg', 'Jose Ligero Loarte', 'CC BY-SA 4.0'],
    ['plovdiv', 'Plovdiv', 'Bulgaria', 42.1354, 24.7453, 'BG', 'c/c3/Roman_Theatre_Plovdiv_3.jpg', 'MrPanyGoff', 'CC BY-SA 3.0'],
    ['positano', 'Positano', 'Italy', 40.6281, 14.4850, 'IT', '9/9b/Positano_Sunset.JPG', 'JeCCo', 'CC BY 4.0'],
    ['bled', 'Bled', 'Slovenia', 46.3683, 14.1146, 'SI', '8/84/Lake_Bled_from_the_Mountain.jpg', 'Canadianhockey91', 'CC BY-SA 3.0'],
    ['hallstatt', 'Hallstatt', 'Austria', 47.5622, 13.6493, 'AT', 'b/b0/Hallstatt_-_Zentrum_.JPG', 'C.Stadler/Bwag', 'CC BY-SA 4.0'],
    ['tbilisi', 'Tbilisi', 'Georgia', 41.7151, 44.8271, 'GE', '4/45/View_of_Tbilisi_from_Tabori_Church_2023-10-08-2.jpg', 'Alexey Komarov', 'CC BY-SA 4.0']
  ];
  // Individual places used in the landing illustrations.
  const S = [
    ['jeronimos', 'Jerónimos Monastery', '0/0e/1502_legte_K%C3%B6nig_Manuel_I._den_Grundstein_f%C3%BCr_das_Hieronymus_Kloster_in_Lissabon._06.jpg', 'Holger Uwe Schmitt', 'CC BY-SA 4.0'],
    ['belem', 'Belém Tower', '6/65/Torre_Bel%C3%A9m_April_2009-4a.jpg', 'Alvesgaspar', 'CC BY-SA 3.0'],
    ['pena', 'Pena Palace', '3/3e/Sintra_-_Palacio_da_Pena_%2820332995770%29.jpg', 'Singa Hitam', 'CC BY 2.0']
  ];
  const file = p => p.split('/').slice(2).join('/');
  const url = (p, w) => `${C}${p}/${w}px-${file(p)}`;
  const credit = (p, author, license) => ({ author, license, page: 'https://commons.wikimedia.org/wiki/File:' + file(p) });
  const DEST = {};
  D.forEach(([key, name, country, lat, lon, cc, p, author, license]) => {
    DEST[key] = { key, name, country, lat, lon, cc, src: w => url(p, w), credit: credit(p, author, license) };
  });
  const SPOTS = {};
  S.forEach(([key, name, p, author, license]) => { SPOTS[key] = { key, name, src: w => url(p, w), credit: credit(p, author, license) }; });
  // Link that opens the planner with the destination already picked.
  const tr = s => (window.OT && window.OT.t ? window.OT.t(s) : s);
  const planHref = d => '/app#/new?' + new URLSearchParams({ dest: tr(d.name), lat: d.lat, lon: d.lon, country: tr(d.country), cc: d.cc }).toString();
  // Find a destination by its English or translated name (used by the planner).
  const findDest = name => { const n = String(name || '').trim().toLowerCase(); return Object.values(DEST).find(d => d.name.toLowerCase() === n || tr(d.name).toLowerCase() === n) || null; };
  window.OT = window.OT || {};
  window.OT.DEST = DEST;
  window.OT.SPOTS = SPOTS;
  window.OT.planHref = planHref;
  window.OT.findDest = findDest;
})();
