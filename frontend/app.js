(() => {
  'use strict';

  const API = (window.API_BASE || '').replace(/\/+$/, '');
  const $ = (id) => document.getElementById(id);
  const rupiah = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
  const tanggal = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  const LABEL = { regular: 'Regular', vip: 'VIP' };
  const money = (n) => rupiah.format(n).replace(/\s/g, '');

  let tickets = [];
  let loaded = false;
  let formCount = 0;
  let apiKey = sessionStorage.getItem('apiKey') || '';

  async function api(method, path, body) {
    let res;
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (apiKey) headers['x-api-key'] = apiKey;
    try {
      res = await fetch(API + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      throw new Error(e.name === 'TimeoutError'
        ? 'API tidak menjawab dalam 15 detik. Coba lagi.'
        : 'API tidak bisa dihubungi. Periksa koneksi, alamat di config.js, dan pengaturan CORS.');
    }
    if (res.status === 401) {
      showGate(apiKey ? 'Kunci ditolak. Periksa lagi, lalu coba sekali lagi.' : '');
      throw Object.assign(new Error('Kunci panitia diperlukan.'), { status: 401 });
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (res.ok && data !== null) return data;
    const message = res.status === 403
      ? 'API menolak permintaan (403). Periksa apakah API di AWS masih aktif.'
      : (data && data.error) || `API menjawab dengan status ${res.status}.`;
    throw Object.assign(new Error(message), { status: res.status });
  }

  function showGate(message) {
    apiKey = '';
    sessionStorage.removeItem('apiKey');
    loaded = false;
    $('desk').hidden = true;
    $('lock').hidden = true;
    $('gate').hidden = false;
    $('summary').textContent = 'Loket terkunci. Masukkan kunci panitia untuk melihat tiket.';
    $('key-error').textContent = message;
    $('key').setAttribute('aria-invalid', message ? 'true' : 'false');
    $('key').value = '';
    $('key').focus();
  }

  function unlock(event) {
    event.preventDefault();
    const value = $('key').value.trim();
    // Header HTTP hanya menerima karakter ASCII.
    if (!/^[\x21-\x7e]+$/.test(value)) {
      $('key-error').textContent = value ? 'Kunci hanya berisi huruf, angka, dan simbol tanpa spasi.' : 'Isi kunci panitia.';
      $('key').setAttribute('aria-invalid', 'true');
      return $('key').focus();
    }
    apiKey = value;
    sessionStorage.setItem('apiKey', value);
    $('gate').hidden = true;
    $('desk').hidden = false;
    load();
  }

  let toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 5000);
  }

  function renderSummary() {
    if (!loaded) return;
    const vip = tickets.filter((t) => t.type === 'vip').length;
    const total = tickets.reduce((sum, t) => sum + t.price, 0);
    $('summary').textContent = tickets.length
      ? `${tickets.length} tiket, terdiri dari ${tickets.length - vip} Regular dan ${vip} VIP. Total harga ${money(total)}.`
      : 'Belum ada tiket tercatat.';
  }

  function showState(message, canRetry = false) {
    $('state').hidden = !message;
    $('state-text').textContent = message || '';
    $('retry').hidden = !canRetry;
  }

  function showEmptyIfNeeded() {
    showState(tickets.length ? '' : 'Daftar masih kosong. Isi karcis di atas, lalu tekan Tambah tiket.');
  }

  function buildForm({ ticket, submitLabel, busyLabel, onSubmit, onCancel }) {
    const form = $('tpl-form').content.firstElementChild.cloneNode(true);
    const uid = `f${++formCount}`;
    const part = (sel) => form.querySelector(sel);
    const name = part('[data-id="name"]');
    const price = part('[data-id="price"]');
    const radios = form.querySelectorAll('input[type="radio"]');
    const submit = part('[data-submit]');
    const cancel = part('[data-cancel]');

    // Buat id unik karena bisa ada lebih dari satu form di halaman.
    [['name', name], ['price', price]].forEach(([key, input]) => {
      input.id = `${uid}-${key}`;
      part(`[data-for="${key}"]`).htmlFor = input.id;
      const error = part(`[data-error="${key}"]`);
      error.id = `${input.id}-error`;
      input.setAttribute('aria-describedby', error.id);
    });
    radios.forEach((r) => { r.name = `${uid}-type`; });

    const currentType = () => form.querySelector('input[type="radio"]:checked').value;
    const preview = () => {
      form.dataset.type = currentType();
      part('[data-preview="type"]').textContent = LABEL[currentType()];
      const n = price.valueAsNumber;
      part('[data-preview="price"]').textContent = Number.isSafeInteger(n) && n >= 0 ? money(n) : 'Rp0';
    };

    const setError = (key, message) => {
      part(`[data-error="${key}"]`).textContent = message;
      const input = key === 'name' ? name : key === 'price' ? price : null;
      if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
    };

    function fill(value) {
      name.value = value ? value.buyer_name : '';
      price.value = value ? value.price : '';
      radios.forEach((r) => { r.checked = r.value === (value ? value.type : 'regular'); });
      ['name', 'price', 'form'].forEach((k) => setError(k, ''));
      preview();
    }

    submit.textContent = submitLabel;
    if (onCancel) {
      cancel.hidden = false;
      cancel.addEventListener('click', onCancel);
      form.addEventListener('keydown', (e) => { if (e.key === 'Escape') onCancel(); });
    }

    form.addEventListener('input', (e) => {
      if (e.target === name) setError('name', '');
      if (e.target === price) setError('price', '');
      preview();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = { buyer_name: name.value.trim(), type: currentType(), price: price.valueAsNumber };
      setError('form', '');
      setError('name', data.buyer_name ? '' : 'Isi nama pembeli.');
      const priceOk = Number.isSafeInteger(data.price) && data.price >= 0;
      setError('price', priceOk ? '' : 'Isi harga dengan angka bulat, 0 atau lebih.');
      if (!data.buyer_name) return name.focus();
      if (!priceOk) return price.focus();

      submit.disabled = true;
      cancel.disabled = true;
      submit.textContent = busyLabel;
      try {
        await onSubmit(data);
      } catch (error) {
        setError('form', error.message);
      } finally {
        submit.disabled = false;
        cancel.disabled = false;
        submit.textContent = submitLabel;
      }
    });

    fill(ticket);
    return { form, fill, name };
  }

  function buildItem(ticket) {
    const li = document.createElement('li');
    showTicket(li, ticket);
    return li;
  }

  function showTicket(li, ticket) {
    const card = $('tpl-ticket').content.firstElementChild.cloneNode(true);
    const field = (key) => card.querySelector(`[data-field="${key}"]`);
    const q = (sel) => card.querySelector(sel);
    card.dataset.type = ticket.type;
    field('name').textContent = ticket.buyer_name;
    field('number').textContent = `No. ${ticket.id.slice(0, 8).toUpperCase()}`;
    field('date').textContent = `Dibuat ${tanggal.format(new Date(ticket.created_at))}`;
    field('type').textContent = LABEL[ticket.type] || ticket.type;
    field('price').textContent = money(ticket.price);
    q('[data-edit]').setAttribute('aria-label', `Ubah tiket ${ticket.buyer_name}`);
    q('[data-delete]').setAttribute('aria-label', `Hapus tiket ${ticket.buyer_name}`);

    q('[data-edit]').addEventListener('click', () => editTicket(li, ticket));

    const confirmBox = q('[data-confirm]');
    const setConfirming = (on) => {
      confirmBox.hidden = !on;
      q('.actions').hidden = on;
      q('[data-error="form"]').textContent = '';
      (on ? q('[data-no]') : q('[data-delete]')).focus();
    };
    field('question').textContent = `Hapus tiket ${ticket.buyer_name}? Data tidak bisa dikembalikan.`;
    q('[data-delete]').addEventListener('click', () => setConfirming(true));
    q('[data-no]').addEventListener('click', () => setConfirming(false));
    confirmBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') setConfirming(false); });
    q('[data-yes]').addEventListener('click', () => removeTicket(li, ticket, card));

    li.replaceChildren(card);
  }

  function editTicket(li, ticket) {
    const back = (value) => {
      showTicket(li, value);
      li.querySelector('[data-edit]').focus();
    };
    const { form, name } = buildForm({
      ticket,
      submitLabel: 'Simpan perubahan',
      busyLabel: 'Menyimpan…',
      onCancel: () => back(ticket),
      onSubmit: async (data) => {
        const updated = await api('PUT', `/api/tickets/${encodeURIComponent(ticket.id)}`, data);
        tickets = tickets.map((t) => (t.id === updated.id ? updated : t));
        renderSummary();
        back(updated);
        toast(`Perubahan tiket ${updated.buyer_name} tersimpan.`);
      },
    });
    li.replaceChildren(form);
    name.focus();
  }

  async function removeTicket(li, ticket, card) {
    const yes = card.querySelector('[data-yes]');
    const no = card.querySelector('[data-no]');
    yes.disabled = no.disabled = true;
    yes.textContent = 'Menghapus…';
    try {
      await api('DELETE', `/api/tickets/${encodeURIComponent(ticket.id)}`);
      toast(`Tiket ${ticket.buyer_name} dihapus.`);
    } catch (error) {
      if (error.status !== 404) {
        card.querySelector('[data-error="form"]').textContent = error.message;
        yes.disabled = no.disabled = false;
        yes.textContent = 'Ya, hapus';
        return;
      }
      toast(`Tiket ${ticket.buyer_name} sudah tidak ada di server.`);
    }
    tickets = tickets.filter((t) => t.id !== ticket.id);
    li.remove();
    renderSummary();
    showEmptyIfNeeded();
    $('daftar').focus();
  }

  async function load() {
    $('reload').disabled = true;
    $('list').replaceChildren();
    loaded = false;
    $('summary').textContent = 'Memuat daftar tiket…';
    showState('Mengambil daftar tiket dari API…');
    try {
      const data = await api('GET', '/api/tickets');
      if (!Array.isArray(data)) throw new Error('Jawaban API bukan daftar tiket.');
      tickets = data;
      loaded = true;
      $('list').replaceChildren(...tickets.map(buildItem));
      renderSummary();
      showEmptyIfNeeded();
      $('lock').hidden = !apiKey;
    } catch (error) {
      if (error.status === 401) return;
      tickets = [];
      $('summary').textContent = 'Daftar tiket belum bisa dimuat.';
      showState(error.message, true);
    } finally {
      $('reload').disabled = false;
    }
  }

  const blank = buildForm({
    submitLabel: 'Tambah tiket',
    busyLabel: 'Menambahkan…',
    onSubmit: async (data) => {
      const created = await api('POST', '/api/tickets', data);
      blank.fill();
      blank.name.focus();
      toast(`Tiket ${created.buyer_name} ditambahkan.`);
      if (!loaded) return load();
      tickets = [created, ...tickets];
      const item = buildItem(created);
      item.classList.add('is-new');
      $('list').prepend(item);
      renderSummary();
      showEmptyIfNeeded();
    },
  });
  $('new-slot').append(blank.form);
  $('reload').addEventListener('click', load);
  $('retry').addEventListener('click', load);
  $('gate').addEventListener('submit', unlock);
  $('lock').addEventListener('click', () => { $('list').replaceChildren(); showGate(''); });
  load();
})();
