import { createHash } from "node:crypto";
import type { DebtRow, CustomerCredit } from "./erpnext-debts";
import type { DebtBreakdown } from "./sales-command";

// Review of 2026-12-28. Fingerprints avoid embedding customer identifiers in source.
// Match only the issuing branch and exact ERP customer code, never display names.
const approved: Record<string, readonly string[]> = {
  misrata_cut: [
    "fb9c450407b5a0e12f391e44ed05c739073a8baeab91f08cb401b6893f53f093", // shared customer directory, row 6184
  ],
  misrata_cut_new: [
    "dfd41ddfdc48cca47d463eef7de9cc6b874e293d11678861729e5c88c748859f", // shared customer directory, row 5956
  ],
  tameer: [
    "96d134c51381da321f80ddf34779ac721393dc3f9f030b4697544430c94c51ee", // row 1574
    "fe95b59e1936b0f26ff4e13f15a825cdd1e51fb5e83ba37f2f6fec480aae0b61", // row 1569
    "288625be5c05605a282b1c413557ad132e6cd13ad8f3febdf24168dd53d0cccd", // row 1553
    "5233e06786566e9c7e051e4d53f470e6d9c9130ad83f3ee2a745a5c6aa967def", // row 1552
    "005649a163ba7e5b42c2cfc74e1eb56bbb1a46fca0f8182b0f4983f87cdc50d5", // row 1551
    "b464328564c4264bed060099f99d180490d8239fabc6fa4cc6f5b681171e667f", // row 5597
    "9a7e480c820aa716ad1a979be7d0a4c0e08cbc06bb55ea29293b32490c32258c", // row 5632
    "6d9f8dfdef701c461da6dcdc133a7731e40111cb16cabd7a8211beccf2e4c97a", // row 5628
    "edc7cc2ccf91759d369a72bdb375d99503a29023a0dc9f550304d8d297236984", // row 5606
    "24117de3cabb5d764fae5683f23ecf53893d3bdc1e34df084452f21c2225867f", // row 2236
    "2a9280111d32da6a3c460d74dd1f5a2926e1ac2cc4f7eaf6f4b98b4a80ef4a12", // row 1563
  ],
  ain_zara: [
    "89491e051f319d65195c1ec4c73bc32a6ee3fc5c85472949d677206af21f0740", // row 9229
    "155696c31c9fc40cbfc499037cdb2c5bb4d5f3deb6abb1b0841fc30ef622dd4a", // row 11325
    "f52e436393e71badfeba4c5242d9f7350337f2350a1b1955d53bcc041b6e7167", // row 11326
    "0fe87e76b14871e1c88d6b78fb7a73145935b3a7a1616c34b022148b070420b6", // row 11327
    "9925a93db7e2ab2d6719a010ce4fc2fb8cd0ed771760dcfa227a2bbc61cfe9a6", // row 11328
  ],
  enbaak: [
    "f45967ecb8ac89504ce3a452351e0e97300586cb9e2f01efcf7188ce9dccf71f", // row 8913
    "5edfdf6a298a8bd0f5129e1b0e46713912db9f67f280545fcc53e8eaf4e4e7c6", // row 8461
    "44c5920e0c69583fad1751ed236c477fdaf6a166bf7dd9f9070628ecb5c8263e", // row 8949
    "1438af1ed6b165d9cd38c91fba9a11bd5ccd635276e96d1c68b158575c7824e6", // row 8952
    "bfd95aa1129380c29c4184161d87c3cbdcf2b4e89fb1a510f729bca45c29f6d9", // row 8950
    "179e8bf584ad78c9c37249fd826c0f4e056d147fb0f71d16a7958dfa287d3dc3", // row 8948
    "f8667c7737931b97b21ad0408bfdb2001d5a9e6091ce8f81705432a7e385e645", // row 8954
    "3e916b6c4585625c34339a134daa2b518471b484575186f3b1c443313487cee3", // row 8951
    "08353326b66c55eff6c3315b173693360d8c246b569fca1ec853890f96ec7731", // row 8953
    "2ba1b5cf70337cf4974ccf6260bf8f9ca5a8726710c2743c91366f66eb8c4f1a", // row 8958
    "18e08d51653ea51e2809157e0d8dead1e050676f247f58db6028f4cf671c7932", // row 8388
  ],
  wadi_al_rabee: [
    "feb6f950b5556665e3c4689a0a3dab9880370771537018c45dc43436f2712c26", // row 13353
    "8b4ae871d84cc4ad899816cae8d64c0cdeb57cf70beeae9c859cfac67e0b68e1", // row 13354
    "f8331a0b6c3eea6c1a46a4a03d079c8e304003f3774f7841882fb19684776e98", // row 13351
    "65ea53d7768cafe9b036119b20049ac40360c807f1b4484c9eab8f00f659300a", // row 13349
    "ec5add6c769c3b6056c045bea9088bbd16ea2f186824500d2594cd6a0904e441", // row 13355
    "7edc8131e4377ceb0b60a872543153913e32b253dd5d781b307f2725297bad5b", // row 13350
    "4982a46c6b414f6ad820762cbca874a6f438015da5b278ff1b3677975486e258", // row 13352
  ],
  sabaa: [
    "1c6ed655e5a1f09093dd6a382239f9ef9f7415b1075afe8e2cf3f9911ed2d14b", // row 6493
    "953a922538c56fe718de403c587b8b9970ff602fea76947c78ec1fce69e7f660", // row 8178
    "34127877b0f5022e03a5e209683ab9a72422a92ddbb3f2df8cb6a55033262b3e", // row 8179
    "b9123fc5977de06aab9036814510646e867773dee3aaf73ffa7b52feb337d310", // row 8176
    "44d3dcd6e97193fc08b98a726fe861519d5675a35c16f030e00f808d7b5046b2", // row 8177
    "45364f2006f85ef10761813871cce288ceff1424850df1dbfa4334579bff6abe", // row 6377
    "b705db764b9cb7644eac8621992a1fedaadeea50ab8c261f5b82dd3a03908e36", // row 6378
    "8c2eebd6fa8ebb02b3a71bae84250908d6aca32cb17ab2f3be59a557e39d97f5", // row 7706
  ],
  gr: [
    "d83c65cda385c5d490ea7f8a1fd2c35c27e716a3da4c66cc32acd30b53b6e049", // row 6183
    "7105bca2c689ed249442641e6055f0cc57e7bc5b561e2670bb1b934c4e16488d", // row 6184
    "99585f3bc1091a999a50a6a77cc493533b1183a6d59947d7fbe0f2826ebd6064", // row 6185
    "540d314971ee240a25981fad242bbef3d30b77834d92aca75c86f811a165867d", // row 6186
    "e0ee915794fda74dc75d72531ecb68a544fecad21c65fcf52b8112085a34cce0", // row 6187
    "1421d98bcecee6e8781d468a3b4c6ccf07b2c8f5a0a088d1be2d02b935dc6c9a", // row 6188
    "2b3b51e8cdb934314914b093d1d4620e305927b2ed397e7d668ed6d5b5916f8f", // row 6189
    "18449cc97086623effa7636e419bba4ab874dd733d7990215fa121d0180139bd", // row 6190
    "57febc7b969684144037d831f5c64eeac08c35d6a722367c934b057dbf919526", // row 6191
    "aa8f9eab0d1351fa8fd7928371bff8a1146537020238d55a9b9be01d7a356f04", // row 6192
    "70967046f48b3f2f583b421b89b2d2e91149f1f3937d2ef5b2fa3180847605e0", // row 6193
    "3a2483ee716fc9a8e59160edab295f2bd134c06c69b513de619166acb75b556e", // row 6194
  ],
};

export const specialGroups = ["مجموعة سلف الشركات الفرعية", "مديونية شركة قرارة القديمة"];

export function category(branch: string, code: string, group: string) {
  if (group.trim() === specialGroups[0]) return "advances";
  if (group.trim() === specialGroups[1]) return "legacy";
  const key = createHash("sha256")
    .update(branch + "|" + code)
    .digest("hex");
  return approved[branch]?.includes(key) ? "internal" : "customers";
}

export function splitDebts(branch: string, rows: DebtRow[], credits: CustomerCredit[]) {
  const breakdown: DebtBreakdown = { internal: [], advances: [], legacy: [] };
  const customers: DebtRow[] = [];
  for (const row of rows) {
    const kind = category(branch, row.customerCode, row.group);
    if (kind === "customers") customers.push(row);
    else breakdown[kind].push({ name: row.name, debit: row.balance, credit: 0 });
  }
  for (const row of credits) {
    const code = row.id.slice(0, -(row.currency.length + 1));
    const kind = category(branch, code, row.group);
    if (kind !== "customers") breakdown[kind].push({ name: row.name, debit: 0, credit: row.balance });
  }
  return { customers, breakdown };
}
