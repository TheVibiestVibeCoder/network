<?php
/**
 * Mail for the team calendar: sending through the shared calendar account's
 * SMTP login, and reading its mailbox over IMAP (phase 4 of
 * docs/kalender-spec.md).
 *
 * Both are small socket clients, the same ones cli/caldav-probe.php proved
 * against the mail server in phase 0: SMTP on port 465 (TLS from the start),
 * IMAP on 993. Invitations go out with From = the organizer and the shared
 * account as the envelope, which Gmail accepted with SPF, DKIM and DMARC
 * passing (T5); bounces land in the shared account's mailbox.
 */

// ---------------------------------------------------------------------------
// Direct web access guard
// ---------------------------------------------------------------------------
if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

/** Hands one finished message to the mail server. Tests use their own. */
interface MailSender
{
    /**
     * @param list<string> $recipients envelope recipients
     * @throws RuntimeException when the server does not take it
     */
    public function send(string $envelope, array $recipients, string $message): void;
}

/** The shared calendar account's SMTP login. */
final class SmtpMailSender implements MailSender
{
    public static function configured(): bool
    {
        return CALENDAR_MAIL_HOST !== '' && CALENDAR_ACCOUNT !== '' && CALENDAR_ACCOUNT_PASSWORD !== '';
    }

    public function send(string $envelope, array $recipients, string $message): void
    {
        if (!self::configured()) {
            throw new RuntimeException('Sending mail is not set up (CALENDAR_MAIL_HOST in .env).');
        }
        $smtp = new SmtpClient(CALENDAR_MAIL_HOST, 465);
        try {
            $smtp->ehlo(parse_url(APP_BASE_URL !== '' ? APP_BASE_URL : 'http://crm.local', PHP_URL_HOST) ?: 'crm.local');
            $smtp->auth(CALENDAR_ACCOUNT, CALENDAR_ACCOUNT_PASSWORD);
            $smtp->mailFrom($envelope);
            foreach ($recipients as $recipient) {
                $smtp->rcptTo($recipient);
            }
            $smtp->data($message);
        } finally {
            $smtp->quit();
        }
    }
}

final class SmtpClient
{
    /** @var resource */
    private $socket;

    public function __construct(string $host, int $port = 465)
    {
        $context = stream_context_create(['ssl' => ['peer_name' => $host, 'verify_peer' => true, 'verify_peer_name' => true]]);
        $socket = @stream_socket_client('ssl://' . $host . ':' . $port, $errno, $errstr, 20, STREAM_CLIENT_CONNECT, $context);
        if ($socket === false) {
            throw new RuntimeException('The mail server could not be reached (' . $errstr . ').');
        }
        stream_set_timeout($socket, 60);
        $this->socket = $socket;
        $this->expect([220]);
    }

    public function ehlo(string $name): void
    {
        $this->line('EHLO ' . $name);
        $this->expect([250]);
    }

    public function auth(string $user, string $password): void
    {
        $this->line('AUTH PLAIN ' . base64_encode("\0" . $user . "\0" . $password));
        $this->expect([235]);
    }

    public function mailFrom(string $address): void
    {
        $this->line('MAIL FROM:<' . $address . '>');
        $this->expect([250]);
    }

    public function rcptTo(string $address): void
    {
        $this->line('RCPT TO:<' . $address . '>');
        $this->expect([250, 251]);
    }

    public function data(string $message): void
    {
        $this->line('DATA');
        $this->expect([354]);
        $normalized = preg_replace("/\r\n|\r|\n/", "\r\n", $message) ?? $message;
        $stuffed = preg_replace('/^\./m', '..', $normalized) ?? $normalized;
        fwrite($this->socket, rtrim($stuffed, "\r\n") . "\r\n.\r\n");
        $this->expect([250]);
    }

    public function quit(): void
    {
        try {
            $this->line('QUIT');
            $this->expect([221]);
        } catch (RuntimeException $e) {
            // The message is already through, or already refused.
        }
        if (is_resource($this->socket)) {
            fclose($this->socket);
        }
    }

    private function line(string $line): void
    {
        fwrite($this->socket, $line . "\r\n");
    }

    private function expect(array $codes): void
    {
        do {
            $line = fgets($this->socket);
            if ($line === false) {
                throw new RuntimeException('The mail server closed the connection.');
            }
            $line = rtrim($line, "\r\n");
        } while (isset($line[3]) && $line[3] === '-');
        if (!in_array((int) substr($line, 0, 3), $codes, true)) {
            throw new RuntimeException('The mail server refused: ' . $line);
        }
    }
}

/** A small IMAP client: enough to read the shared account's inbox and file what was handled. */
final class ImapClient
{
    /** @var resource */
    private $socket;
    private int $tag = 0;

    public function __construct(string $host, int $port = 993)
    {
        $context = stream_context_create(['ssl' => ['peer_name' => $host, 'verify_peer' => true, 'verify_peer_name' => true]]);
        $socket = @stream_socket_client('ssl://' . $host . ':' . $port, $errno, $errstr, 20, STREAM_CLIENT_CONNECT, $context);
        if ($socket === false) {
            throw new RuntimeException('The mailbox could not be reached (' . $errstr . ').');
        }
        stream_set_timeout($socket, 30);
        $this->socket = $socket;
        if (strpos($this->readLine(), '* OK') !== 0) {
            throw new RuntimeException('The mailbox answered unexpectedly.');
        }
    }

    public function login(string $user, string $password): void
    {
        [$status] = $this->command('AUTHENTICATE PLAIN ' . base64_encode("\0" . $user . "\0" . $password));
        if (stripos($status, 'OK') !== 0) {
            throw new RuntimeException('The mailbox refused the login.');
        }
    }

    /** @return array{0: string, 1: list<string>} tagged status, untagged lines with literals inlined */
    public function command(string $command): array
    {
        $tag = 'c' . (++$this->tag);
        fwrite($this->socket, $tag . ' ' . $command . "\r\n");
        $responses = [];
        while (true) {
            $line = $this->readLine();
            while (preg_match('/\{(\d+)\}\r\n$/', $line, $m)) {
                $line .= $this->readBytes((int) $m[1]);
                $line .= $this->readLine();
            }
            if (strncmp($line, $tag . ' ', strlen($tag) + 1) === 0) {
                return [trim(substr($line, strlen($tag) + 1)), $responses];
            }
            $responses[] = $line;
        }
    }

    public function select(string $folder): bool
    {
        [$status] = $this->command('SELECT ' . self::quote($folder));
        return stripos($status, 'OK') === 0;
    }

    /** Creates the folder unless it is there; true when it is there afterwards. */
    public function ensureFolder(string $folder): bool
    {
        [$status] = $this->command('CREATE ' . self::quote($folder));
        if (stripos($status, 'OK') === 0) {
            $this->command('SUBSCRIBE ' . self::quote($folder));
            return true;
        }
        return stripos($status, 'ALREADYEXISTS') !== false || stripos($status, 'exists') !== false;
    }

    /** @return list<int> */
    public function search(string $criteria): array
    {
        [, $responses] = $this->command('UID SEARCH ' . $criteria);
        foreach ($responses as $line) {
            if (preg_match('/^\* SEARCH([\d ]*)/', $line, $m)) {
                return array_values(array_map('intval', array_filter(explode(' ', trim($m[1])), 'strlen')));
            }
        }
        return [];
    }

    /** The whole message, without marking it read. */
    public function fetch(int $uid): ?string
    {
        [, $responses] = $this->command('UID FETCH ' . $uid . ' (BODY.PEEK[])');
        $text = implode('', $responses);
        if (preg_match('/BODY\[\] \{(\d+)\}\r\n/', $text, $m, PREG_OFFSET_CAPTURE)) {
            return substr($text, $m[0][1] + strlen($m[0][0]), (int) $m[1][0]);
        }
        return null;
    }

    public function markSeen(int $uid): void
    {
        $this->command('UID STORE ' . $uid . ' +FLAGS (\\Seen)');
    }

    /** Into another folder: MOVE where the server has it, else copy and delete. */
    public function move(int $uid, string $folder): bool
    {
        [$status] = $this->command('UID MOVE ' . $uid . ' ' . self::quote($folder));
        if (stripos($status, 'OK') === 0) {
            return true;
        }
        [$copied] = $this->command('UID COPY ' . $uid . ' ' . self::quote($folder));
        if (stripos($copied, 'OK') !== 0) {
            return false;
        }
        $this->command('UID STORE ' . $uid . ' +FLAGS (\\Deleted \\Seen)');
        $this->command('EXPUNGE');
        return true;
    }

    public function logout(): void
    {
        try {
            $this->command('LOGOUT');
        } catch (RuntimeException $e) {
            // Closing anyway.
        }
        if (is_resource($this->socket)) {
            fclose($this->socket);
        }
    }

    public static function quote(string $value): string
    {
        return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $value) . '"';
    }

    private function readLine(): string
    {
        $line = fgets($this->socket);
        if ($line === false) {
            throw new RuntimeException('The mailbox closed the connection.');
        }
        return $line;
    }

    private function readBytes(int $length): string
    {
        $data = '';
        while (strlen($data) < $length) {
            $chunk = fread($this->socket, $length - strlen($data));
            if ($chunk === false || $chunk === '') {
                throw new RuntimeException('The mailbox closed the connection.');
            }
            $data .= $chunk;
        }
        return $data;
    }
}
