# Watch the jobs of a Linux server

Two different problems, two events:

- **The job failed.** systemd starts `ross-hooks-failed@`, which publishes `job.failed`, at most once a day for each job.
- **The job never ran**, because the timer was disabled or the machine was off. Nothing on the server can report that. Each run gives a beat, and ross_hooks publishes `heartbeat.missed` when the next one is late.

It needs bash, curl and systemd 249 or newer. For jobs of your user:

```bash
install -Dm755 ross-hooks-report ~/.local/bin/ross-hooks-report
install -Dm644 -t ~/.config/systemd/user ross-hooks-ok@.service ross-hooks-failed@.service

# In ~/.config/ross-hooks: url, key (chmod 600) and jobs
echo 'nightly-backup 1440 120' >> ~/.config/ross-hooks/jobs   # every day, up to 2 hours late

install -Dm644 report.conf ~/.config/systemd/user/nightly-backup.service.d/report.conf
systemctl --user daemon-reload
```

A job without a line in `jobs` reports only its failures. That is enough for those that run every few minutes.

For jobs of the system, copy the units to `/etc/systemd/system`, add `User=` with your user and write the full path of the script, because there `%h` is the home of root.

The endpoint that receives the messages has to ask for `job.failed`, `heartbeat.missed` and `heartbeat.recovered`.
