<script>
  let { title = '', wide = false, xl = false, onclose = () => {}, children } = $props();
  let backdropEl = $state();

  function handleKey(e) {
    if (e.key !== 'Escape') return;
    const backdrops = document.querySelectorAll('.modal-backdrop');
    if (backdrops.length === 0 || backdrops[backdrops.length - 1] === backdropEl) onclose();
  }
</script>

<svelte:window onkeydown={handleKey} />

<div
  bind:this={backdropEl}
  class="modal-backdrop"
  role="presentation"
  onclick={(e) => {
    if (e.target === e.currentTarget) onclose();
  }}
>
  <div class="modal" class:wide class:xl role="dialog" aria-modal="true" aria-label={title}>
    <div class="modal-head">
      <h2>{title}</h2>
      <button class="btn ghost sm" type="button" onclick={onclose} aria-label="Close">✕</button>
    </div>
    {@render children()}
  </div>
</div>
