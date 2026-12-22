// Illustrative inputs only. Running the demo never issues an API request.
export const scenarios = [
  {
    name:'Checkout flow', extracted:'auth_token', steps:[
      {method:'POST', path:'/auth/login', response:'200 OK', field:'$.token',
        timings:{dns:16,tcp:27,tls:51,ttfb:102,download:16}, total:212, baseline:230},
      {method:'GET', path:'/cart', response:'200 OK', field:'$.cart.items',
        timings:{dns:0,tcp:21,tls:39,ttfb:76,download:12}, total:148, baseline:142},
      {method:'POST', path:'/orders', response:'201 Created', field:'$.order.id',
        timings:{dns:24,tcp:42,tls:86,ttfb:1620,download:70}, total:1842, baseline:1700,
        medians:{dns:24,tcp:42,tls:86,ttfb:1478,download:70}}
    ]
  },
  {
    name:'Auth refresh', extracted:'session_id', steps:[
      {method:'POST', path:'/session', response:'200 OK', field:'$.session.id',
        timings:{dns:8,tcp:12,tls:24,ttfb:47,download:5}, total:96, baseline:110},
      {method:'POST', path:'/refresh', response:'200 OK', field:'$.token', missing:true,
        timings:{dns:6,tcp:21,tls:28,ttfb:61,download:9}, total:125, baseline:121}
    ]
  },
  {
    name:'Payment webhook', extracted:'payment_id', steps:[
      {method:'POST', path:'/payments', response:'201 Created', field:'$.payment.id',
        timings:{dns:10,tcp:18,tls:32,ttfb:112,download:10}, total:182, baseline:200},
      {method:'POST', path:'/hooks/paid', response:'503 Unavailable', expected:'202 Accepted',
        timings:{dns:4,tcp:12,tls:24,ttfb:260,download:10}, total:310, baseline:224}
    ]
  }
];

export const profileExample = {timings:{dns:0,tcp:12,tls:null,ttfb:100,download:8}, total:120};
export const checkoutHistory = [...Array(23).fill('UP'),'DOWN'];
