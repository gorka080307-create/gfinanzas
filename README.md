# gfinanzas

Aplicación web personal para llevar el control de mi dinero: saldo de mis cuentas e inversiones en bolsa.

## Qué hace

- **Patrimonio**: cuánto tienes en total (cuentas + inversiones), con su evolución mes a mes.
- **Cuentas**: banco, efectivo, ahorro, bróker… con su saldo. «Ajustar saldo» pone el saldo exacto que tienes ahora y «Editar» cambia el nombre o el tipo.
- **Registrar operaciones**: compras, ventas y dividendos, con fecha, número de acciones, precio y comisión.
- **Cartera**: acciones que tienes de cada valor, precio medio (con comisiones incluidas), capital invertido y, al escribir el precio actual, ganancia o pérdida latente y peso de cada valor.
- **Importar de Revolut** (*Operaciones → Importar de Revolut*): lee el *Account statement* de Stocks en CSV (Invest → Más → Documentos → Stocks → Account statement) y crea las compras, ventas, dividendos y splits con su moneda, acciones fraccionadas y comisión. Puede añadir solo las nuevas (sin duplicar) o sustituir todas tus operaciones. El archivo se lee solo en el navegador.
- **Ventas**: ganancia o pérdida de cada venta calculada con el método **FIFO** (el que usa Hacienda), con la comisión de compra sumada al coste y la de venta restada del ingreso. Si el total no cuadra, puedes editar cualquier operación en *Operaciones* o corregir la cifra con el botón «Corregir» de *Ganancia realizada* (se guarda como un ajuste manual).
- **Calculadora de venta**: simula cuánto ganarías vendiendo ahora a un precio, sin guardar nada. Al apuntar una venta también ves el resultado antes de guardarla.
- **Gráficos**: evolución del capital invertido, distribución de la cartera, ganancia latente por valor, resultados por año y ganancia realizada acumulada.
- **Rentabilidad real** (*Inversiones → Rentabilidad*): reconstruye el valor de tu cartera día a día con precios históricos y calcula la rentabilidad ponderada por tiempo (la de tus valores, comparable con un índice), la TIR (la de tu dinero, teniendo en cuenta cuándo metiste cada euro), la máxima caída y una tabla de rentabilidad por meses. La compara con una cartera imaginaria que mete y saca el mismo dinero, los mismos días, en el S&P 500, el Nasdaq 100, el MSCI World, la bolsa mundial o la europea. Usa la clave de Twelve Data.
- **Análisis técnico en directo** (*Inversiones → Análisis*): escribes un ticker y ves al momento sus soportes y resistencias (calculados con los máximos y mínimos de último año y de las últimas sesiones), zonas intradía, cierre anterior, máximo y mínimo del día y de la sesión anterior, pivotes clásicos, medias de 20, 50 y 200 sesiones, VWAP, RSI, MACD, ATR, bandas de Bollinger, volumen relativo y rango de 52 semanas. Todo dibujado sobre un gráfico de velas (intradía de 5 minutos o diario) y en un «mapa de niveles» ordenado por precio con la distancia a cada uno. Incluye un análisis escrito que se actualiza solo, tu precio medio y tu stop-loss sobre el gráfico (con lo que perderías si saltara) y, si tienes clave de Gemini, una explicación ampliada con IA. Puedes cambiar entre velas de 5 minutos, 1 hora, diarias o semanales, trazar tus propias líneas (con un clic en el gráfico), llevar un diario por valor (por qué compraste, tu plan) y tener una lista de seguimiento con el soporte y la resistencia más cercanos de cada valor. Describe la situación: no dice qué comprar ni vender. Usa una clave gratuita de [Twelve Data](https://twelvedata.com/register) (*Ajustes → Datos de mercado*); con la clave de Finnhub, el precio se refresca cada 10 segundos.
- **Gráficos**: gráfico profesional de cada valor (velas, tiempo real o con pocos minutos de retraso según el mercado, histórico completo, rangos de 1 día a todo, indicadores y herramientas de dibujo) gracias a TradingView, junto a tu posición, tu precio medio y tus operaciones en ese valor.
- **Noticias con IA**: escribes un ticker y Gemini (con tu propia clave, guardada cifrada) busca en Google y redacta un informe: resumen, últimas noticias, qué dicen los analistas, próximos eventos, puntos a favor y riesgos, con enlaces a las fuentes. Los informes se guardan en un historial.
- **Ventas**: resumen por año (ganancias, pérdidas, dividendos), indicador orientativo de si superas los límites para tener que declarar (1.000 € de ganancia o 500 € de pérdida), aviso de la regla de los dos meses y exportación a CSV. Los impuestos están al **0 %** por defecto; se pueden activar en *Datos → Ajustes → Impuestos* (escala del ahorro o porcentaje fijo).
- **Pantalla de bloqueo con contraseña**: la primera vez que abres la app eliges tu contraseña. Los datos se guardan cifrados (AES-256, clave derivada con PBKDF2-SHA256 de 600.000 iteraciones), se bloquea sola tras unos minutos sin usarla y frena los intentos repetidos. La contraseña no está en el código ni se guarda en ningún sitio, y se puede cambiar en *Datos → Seguridad*.
- **Barra superior**: estado de Wall Street y de las bolsas europeas (abierto, premercado, postmercado, subasta, cerrado, festivo) con cuenta atrás hasta el próximo cambio, hora y fecha actuales y tu resultado total (latente + ventas + dividendos), siempre visible.
- **Precios automáticos**: con una clave gratuita de [Finnhub](https://finnhub.io/register) (en *Datos → Ajustes*) los precios de tus posiciones abiertas se buscan solos cada 5 minutos. Puedes corregir cualquiera a mano.
- **Multidivisa**: cada operación lleva su moneda (EUR, USD…). Los importes de cada valor se muestran en su moneda y los totales se convierten a la moneda principal con el tipo de cambio de *Datos → Ajustes*.
- **Datos**: copia de seguridad en JSON, exportación e importación de operaciones en CSV y tema claro/oscuro.

## Cómo usarla

Es una página estática, sin servidor ni instalación:

- **En local**: abre `index.html` en el navegador.
- **Online con GitHub Pages**: en el repositorio, *Settings → Pages → Source: Deploy from a branch → `main` / root*. Quedará en `https://<usuario>.github.io/gfinanzas/`.

Los datos se guardan **solo en tu navegador** (localStorage). No se envían a ningún sitio. Si cambias de navegador o de dispositivo, usa *Datos → Descargar copia* y *Restaurar copia*.

Para probarla rápido: *Datos → Cargar datos de ejemplo*.

## Formato CSV

```
fecha;tipo;valor;nombre;cantidad;precio;comision;moneda;notas
2024-01-15;compra;SAN;Banco Santander;300;3,75;5;EUR;
2024-07-22;venta;SAN;Banco Santander;100;4,10;5;EUR;
2024-11-04;dividendo;SAN;;;15,40;2,93;EUR;
```

En los dividendos, `precio` es el importe bruto cobrado y `comision` la retención.

## Avisos

- Si activas los impuestos, la estimación es orientativa: no tiene en cuenta pérdidas de años anteriores ni otros rendimientos.
- Google y Yahoo no permiten consultar cotizaciones desde una página web; por eso se usa Finnhub, que en su plan gratuito cubre sobre todo acciones de EE. UU. Para otras bolsas indica el símbolo o escribe el precio a mano.
- El plan gratuito de Twelve Data cubre sobre todo acciones de EE. UU. (800 consultas al día, 8 por minuto; cada análisis gasta 3). Las zonas y el análisis escrito son orientativos y no son una recomendación de inversión.
- El tipo de cambio se actualiza con el oficial del BCE (frankfurter.dev) salvo que lo fijes a mano.
- Se usa un único tipo de cambio por moneda; para la renta, Hacienda pide el de la fecha de cada operación.
- **No subas tus datos a este repositorio**: es público. Guarda tus copias JSON fuera de él.

## Estructura

```
index.html      interfaz
css/styles.css  estilos (claro y oscuro)
js/vault.js     cifrado de los datos con la contraseña
js/wealth.js    cuentas, gastos, ingresos y patrimonio
js/calc.js      cálculos (FIFO, posiciones, fiscalidad); sin dependencias
js/app.js       lógica de la interfaz y gráficos (Chart.js desde CDN)
js/levels.js    cálculo de soportes, resistencias, pivotes e indicadores; sin dependencias
js/revolut.js   importación del extracto de Revolut (CSV)
js/history.js   cliente de Twelve Data compartido (cola de 8 consultas por minuto, caché en memoria)
js/perf.js      cálculo de rentabilidad (TWR, TIR, cartera sombra en un índice); sin dependencias
js/returns.js   pestaña Rentabilidad
js/analysis.js  pestaña Análisis (Twelve Data, gráfico con Lightweight Charts desde CDN)
```
