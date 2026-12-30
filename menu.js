export const outlet = 'Sakapatat Semarang'

export const tables = [
  ...['01', '02', '03', '04', '05', '06'].map((number, index) => ({
    id: 'G' + number, area: 'Garden', seats: [4, 4, 2, 6, 4, 2][index],
  })),
  ...['01', '02', '03', '04'].map((number, index) => ({
    id: 'T' + number, area: 'Teras', seats: [4, 2, 6, 4][index],
  })),
  ...['01', '02'].map(number => ({ id: 'B' + number, area: 'Bar', seats: 2 })),
]

export const menu = [
  { id: 'fries', name: 'Belgian Fries', category: 'Camilan', station: 'dapur', variants: [
    { id: 'regular', name: 'Regular', price: 35000 }, { id: 'xl', name: 'XL', price: 45000 },
  ], options: ['Chili Fat', 'Curry Ketchup', 'Sweet Relish', 'Andalouse', 'Mayonnaise'] },
  { id: 'wings', name: 'Mighty Wings Original', category: 'Camilan', station: 'dapur', variants: [
    { id: '6', name: '6 pcs', price: 37000 }, { id: '12', name: '12 pcs', price: 68000 },
  ] },
  { id: 'nachos', name: 'Mexican Nachos', category: 'Camilan', station: 'dapur', price: 57000 },
  { id: 'party', name: 'Party Combo', category: 'Camilan', station: 'dapur', price: 115000 },
  { id: 'fat-joe', name: 'Fat Joe', category: 'Burger & Pizza', station: 'dapur', price: 60000 },
  { id: 'sexy-belly', name: 'Sexy Belly', category: 'Burger & Pizza', station: 'dapur', price: 65000 },
  { id: 'margherita', name: 'Classic Margherita Pizza', category: 'Burger & Pizza', station: 'dapur', price: 60000 },
  { id: 'meat-lover', name: 'Meat Lover Pizza', category: 'Burger & Pizza', station: 'dapur', price: 95000 },
  { id: 'rib-eye', name: 'Saka Rib Eye Steak', category: 'Hidangan Utama', station: 'dapur', price: 135000 },
  { id: 'cantonese', name: 'Nasi Goreng Cantonese', category: 'Hidangan Utama', station: 'dapur', price: 50000 },
  { id: 'carbonara', name: 'Creamy & Smoky Carbonara', category: 'Hidangan Utama', station: 'dapur', price: 60000 },
  { id: 'churros', name: 'Homemade Churros', category: 'Dessert', station: 'dapur', price: 35000 },
  { id: 'bintang', name: 'Bintang On Tap', category: 'Bir & Wine', station: 'bar', variants: [
    { id: 's', name: 'S', price: 44000 }, { id: 'm', name: 'M', price: 55000 },
    { id: 'pitcher', name: 'Pitcher', price: 205000 },
  ] },
  { id: 'house-wine', name: 'House Wine', category: 'Bir & Wine', station: 'bar', variants: [
    { id: 'local', name: 'Gelas lokal', price: 75000 }, { id: 'import', name: 'Gelas impor', price: 95000 },
  ] },
  { id: 'old-fashioned', name: 'Old Fashioned', category: 'Cocktail', station: 'bar', price: 110000 },
  { id: 'espresso-martini', name: 'Espresso Martini', category: 'Cocktail', station: 'bar', price: 110000 },
  { id: 'saka-sunset', name: 'Saka Sunset', category: 'Nonalkohol', station: 'bar', price: 38000 },
  { id: 'virgin-mojito', name: 'Virgin Mojito', category: 'Nonalkohol', station: 'bar', variants: [
    { id: 'classic', name: 'Classic', price: 30000 }, { id: 'strawberry', name: 'Strawberry', price: 33000 },
    { id: 'lychee', name: 'Lychee', price: 35000 },
  ] },
  { id: 'tea', name: 'Ice Tea', category: 'Nonalkohol', station: 'bar', price: 22000 },
  { id: 'latte', name: 'Café Latte', category: 'Nonalkohol', station: 'bar', price: 30000 },
]
