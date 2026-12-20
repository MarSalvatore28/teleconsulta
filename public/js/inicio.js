import './errores.js';
import { $, copiar, avisar, enlaceWhatsApp } from './util.js';
import { pedirUnaVez } from './senal.js';

const form = $('#form-crear');
const error = $('#error-crear');

form.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  error.hidden = true;
  const nombreMedico = $('#nombre-medico').value.trim();
  const nombrePaciente = $('#nombre-paciente').value.trim();
  $('#nombre-medico').removeAttribute('aria-invalid');
  if (!nombreMedico) {
    mostrarError('Escriba su nombre para que el paciente sepa con quién entra.');
    $('#nombre-medico').setAttribute('aria-invalid', 'true');
    $('#nombre-medico').focus();
    return;
  }

  const boton = form.querySelector('button[type="submit"]');
  boton.disabled = true;
  boton.textContent = 'Creando…';
  try {
    const { sala, token } = await pedirUnaVez({ tipo: 'crear', nombreMedico, nombrePaciente }, 'creada');
    mostrarCreada({ sala, token, nombreMedico, nombrePaciente });
  } catch (e) {
    mostrarError(e.message);
  } finally {
    boton.disabled = false;
    boton.textContent = 'Crear consulta';
  }
});

function mostrarError(texto) {
  error.textContent = texto;
  error.hidden = false;
}

function mostrarCreada({ sala, token, nombreMedico, nombrePaciente }) {
  const enlace = `${location.origin}/c/${sala}`;
  $('#enlace-paciente').value = enlace;
  $('#enviar-whatsapp').href = enlaceWhatsApp({ enlace, nombreMedico, nombrePaciente });
  // La clave va después del #: el navegador no la manda al servidor en la URL.
  $('#entrar-sala').href = `/c/${sala}#medico=${token}`;
  form.hidden = true;
  $('#creada').hidden = false;
  $('#titulo-creada').focus();
}

$('#copiar-enlace').addEventListener('click', async () => {
  const campo = $('#enlace-paciente');
  const ok = await copiar(campo.value, campo);
  avisar(ok ? 'Enlace copiado.' : 'No se pudo copiar. Seleccione el enlace y cópielo a mano.');
});
