# Guía de Instalación y Arranque en Windows

Plataforma Web Académica de Gestión de Tareas, Rachas de Cumplimiento, Asistente Inteligente y Portal Docente (**UPFIM - 7TIDG2**).

Este proyecto está construido con **Node.js ESM nativo** (`node:http`, `node:sqlite`, `node:crypto`) y un frontend modular en HTML/CSS/JS puro, por lo que **no tiene dependencias externas** (`node_modules`).

---

## 1. Requisitos previos en Windows

1. **Node.js versión `22.0.0` o superior** (obligatorio, ya que utiliza el módulo nativo `node:sqlite`).
2. **Git** (opcional, necesario solo si vas a clonar el repositorio).

### Verificar si ya los tienes instalados

Abre **PowerShell** o **Símbolo del sistema (CMD)** y ejecuta:

```powershell
node -v
npm -v
```

- `node -v` debe mostrar `v22.0.0` o superior (por ejemplo, `v22.x.x` o `v23.x.x`).
- Si no tienes Node.js o tienes una versión menor a la 22, instálalo desde [nodejs.org](https://nodejs.org/) (elige la versión LTS v22+ o Current) o mediante `winget` en PowerShell:

```powershell
winget install OpenJS.NodeJS.LTS
```

> Después de instalar Node.js, **cierra y vuelve a abrir** la terminal para que se actualicen las variables de entorno.

---

## 2. Descargar y abrir el proyecto

### Opción A: Con Git

```powershell
git clone https://github.com/AlexPardo19/plataforma-academica-upfim.git
cd plataforma-academica-upfim
```

> Si descargaste el proyecto en una carpeta llamada `"proyecto classroom"`, usa comillas en el comando `cd`: `cd "proyecto classroom"`.

### Opción B: Carpeta local / ZIP

1. Descomprime o copia la carpeta del proyecto en tu equipo.
2. Abre PowerShell o CMD dentro de esa carpeta (o usa `cd` con comillas porque el nombre contiene un espacio):

```powershell
cd "C:\ruta\a\proyecto classroom"
```

---

## 3. Instalación de dependencias y base de datos

Este proyecto **no requiere `npm install`**, ya que no utiliza paquetes de terceros.

Al iniciar el servidor por primera vez, se crearán automáticamente:
- La base de datos SQLite 3 en `data/academico.sqlite` (en modo `WAL` con `secure_delete = ON`)
- La llave de cifrado local en `data/.master.key` (cifrado `AES-256-GCM` para mensajes privados)
- El directorio de archivos adjuntos `data/uploads/` (con validación de firmas binarias *magic bytes* y límite de 8 MB por archivo)
- El directorio de respaldos atómicos `data/backups/` (cuando el docente genera respaldos mediante `VACUUM INTO`)
- Los datos semilla iniciales (grupos `7TIDG2` y `4° B`, materias, horarios, tareas, actividades de Classroom y cuentas de demostración).

---

## 4. Comandos principales para arrancar y probar

### Arrancar el servidor (modo normal)

```powershell
npm start
```
*(Equivale a `node --no-warnings server/index.js`)*

### Arrancar en modo desarrollo (recarga automática al editar archivos)

```powershell
npm run dev
```
*(Equivale a `node --watch --no-warnings server/index.js`)*

### Ejecutar la suite de pruebas automatizadas

```powershell
npm test
```
*(Equivale a `node --test --no-warnings tests/platform.test.js` y ejecuta las **11 pruebas de integración y blindaje**)*

### Abrir la aplicación

Una vez que la consola muestre:

```text
Plataforma Web Académica UPFIM (SQLite 3 Blindado) ejecutándose en http://localhost:3000
```

Abre tu navegador web en:

- **URL:** `http://localhost:3000`

Para detener el servidor en la terminal, presiona `Ctrl + C`.

---

## 5. Variables de entorno (opcionales)

El proyecto funciona sin configurar ningún archivo `.env`, pero puedes personalizar su comportamiento con las siguientes variables:

| Variable | Valor por defecto | Descripción |
| :--- | :--- | :--- |
| `PORT` | `3000` | Puerto HTTP en el que escucha el servidor. |
| `GEMINI_API_KEY` | *(vacío)* | Llave opcional de Gemini para el Asistente Virtual (sin ella usa el motor local integrado). |
| `TEACHER_ACCESS_CODE` | `UPFIM-DOCENTE-2026` | Código institucional requerido para registrar nuevas cuentas de docente. |
| `DATA_ENCRYPTION_KEY` | *(auto en `data/.master.key`)* | Llave maestra personalizada para cifrado de datos en SQLite. |
| `SESSION_INACTIVITY_MS` | `1800000` (30 min) | Tiempo de inactividad antes de cerrar sesión automáticamente. |
| `NODE_ENV` | *(vacío / desarrollo)* | Si vale `production`, activa cookies `Secure` y desactiva la bandeja demo salvo que `ENABLE_DEMO_INBOX` sea `true`. |
| `ENABLE_DEMO_INBOX` | `true` (en desarrollo) | Si vale `false`, oculta los accesos rápidos demo y la bandeja local de recuperación. |

### Cómo definirlas en Windows antes de arrancar

**En PowerShell:**
```powershell
$env:PORT = "3001"
npm start
```

**En Símbolo del sistema (CMD):**
```cmd
set PORT=3001
npm start
```

---

## 6. Credenciales de prueba (datos semilla)

Si la base de datos se genera desde cero, puedes iniciar sesión con cualquiera de las cuentas de demostración (contraseña común: `Demo1234!`):

| Rol | Nombre | Correo | Grupo |
| :--- | :--- | :--- | :--- |
| **Docente** | Ing. Daniel Hernández Pérez | `daniel.hernandez@upfim.edu.mx` | — |
| **Estudiante** | Heidy Areli Hernández | `estudiante@upfim.edu.mx` | `7TIDG2` |
| **Estudiante** | Ivonne Andrade Candelaria | `ivonne.andrade@upfim.edu.mx` | `7TIDG2` |
| **Estudiante** | Carlos Méndez Pérez | `carlos.mendez@upfim.edu.mx` | `4° B` |

- **Código de registro para nuevos docentes:** `UPFIM-DOCENTE-2026`

---

## 7. Funcionalidades recientes de UX/UI y Seguridad

- **Tema Claro / Oscuro persistente:** Botón en la pantalla de acceso y barra superior que guarda tu preferencia en el navegador.
- **Accesibilidad y controles:** Botón para mostrar/ocultar contraseña, cierre de modales con `Escape`, confirmación previa en acciones destructivas y bloqueo anti-doble envío.
- **Módulo Classroom y Portal Docente:** Publicación y calificación de entregas con adjuntos, libro de calificaciones exportable a CSV, eliminación de materias/horarios docentes y diagnóstico/respaldo atómico de SQLite desde **Configuración de cuenta**.
- **Blindaje activo:** Validación anti-CSRF estricta por origen, tickets SSE efímeros de un solo uso, inspección de *magic bytes* en archivos subidos y purga automática de adjuntos temporales huérfanos.

---

## 8. Solución de problemas comunes en Windows

- **Error `Cannot find module 'node:sqlite'` o fallo de versión:**  
  Tu versión de Node.js es anterior a la `22.0.0`. Actualiza Node.js a la versión 22 o superior y reinicia la terminal.

- **Error `npm.ps1 cannot be loaded because running scripts is disabled on this system` en PowerShell:**  
  Ejecuta los comandos desde **CMD**, o habilita scripts locales en PowerShell con:
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
  ```
  También puedes ejecutar Node directamente sin usar `npm`:
  ```powershell
  node --no-warnings server/index.js
  ```

- **Error `EADDRINUSE: address already in use :::3000`:**  
  El puerto `3000` está ocupado por otro proceso. Inicia en otro puerto:
  ```powershell
  $env:PORT = "3001"; npm start
  ```
  O identifica y cierra el proceso que usa el puerto 3000 en CMD/PowerShell:
  ```powershell
  netstat -ano | findstr :3000
  taskkill /PID <NUMERO_PID> /F
  ```
