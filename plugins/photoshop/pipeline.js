const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForOperation(load, initial, report) {
  let operation = initial;
  const deadline = Date.now() + 7 * 60_000;
  while (operation?.status === 'running' && Date.now() < deadline) {
    await wait(3000);
    const latest = await load();
    if (latest?.id !== initial.id) throw new Error('The operation changed. Reopen the project to see its latest result.');
    operation = latest;
    report(operation);
  }
  return operation;
}

async function finishUpscale(send) {
  const deadline = Date.now() + 10 * 60_000;
  let result = await send('start');
  while (result.status !== 'succeeded') {
    if (Date.now() >= deadline) throw new Error('Your artwork is saved. Reopen the project to resume upscaling.');
    if (result.status === 'ready') result = await send('save');
    else {
      await wait(3200);
      result = await send('status');
    }
    if (result.status === 'none') throw new Error('Your flat artwork is saved. Resume upscaling from the project.');
  }
}

module.exports = { wait, waitForOperation, finishUpscale };
