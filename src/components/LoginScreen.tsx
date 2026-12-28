import React, { useState, useEffect, useCallback } from 'react';
import { Check, Eye, EyeOff, X } from 'lucide-react';
import { User, LoginStaff } from '../types/pos';
import { PosApi } from '../services/api';
import { MaltivaLogo } from './MaltivaLogo';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';
import { Avatar } from './ui/Avatar';
import { Badge } from './ui/Badge';
import { Keypad, backspaceKey } from './ui/Keypad';
import { alertClasses } from './ui/Alert';

interface LoginScreenProps {
  notice?: React.ReactNode;
  onLoginSuccess: (user: User, expiresAt?: number) => void;
  availableUsers: LoginStaff[];
  isOnline: boolean;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  onLoginSuccess,
  notice,
  availableUsers,
  isOnline,
}) => {
  const [authMethod, setAuthMethod] = useState<'pin' | 'password'>('pin');

  const activeStaff = availableUsers;

  // Active staff selection
  const [selectedUser, setSelectedUser] = useState<LoginStaff | null>(() => {
    return activeStaff.length > 0 ? activeStaff[0] : null;
  });

  const [username, setUsername] = useState(() => (activeStaff.length > 0 ? activeStaff[0].username : ''));
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);

  // Live digital clock
  const [currentTime, setCurrentTime] = useState<Date>(new Date());
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedUser && activeStaff.length > 0) {
      setSelectedUser(activeStaff[0]);
      setUsername(activeStaff[0].username);
    }
  }, [activeStaff, selectedUser]);

  // Authentication submission
  const submitAuthentication = useCallback(
    async (targetUsername: string, targetSecret: string) => {
      if (failedAttempts >= 5) {
        setErrorMessage('Terminal locked due to failed attempts. Wait 5 minutes or ask an administrator to unlock.');
        setTimeout(() => setFailedAttempts(0), 5 * 60 * 1000);
        return;
      }
      if (!targetUsername.trim() || !targetSecret.trim()) {
        setErrorMessage('Please enter credentials to continue.');
        return;
      }
      setIsLoading(true);
      setErrorMessage('');

      try {
        const res = await PosApi.login(targetUsername, targetSecret, isOnline);
        setIsLoading(false);
        if (res.success && res.user) {
          setFailedAttempts(0);
          onLoginSuccess(res.user, res.expiresAt);
        } else {
          setFailedAttempts(prev => prev + 1);
          setErrorMessage(res.error || 'Invalid credentials. Please try again.');
          setPin('');
        }
      } catch {
        setIsLoading(false);
        setFailedAttempts(prev => prev + 1);
        setErrorMessage('Authentication error. Please retry.');
        setPin('');
      }
    },
    [failedAttempts, isOnline, onLoginSuccess]
  );

  const handleSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    if (authMethod === 'pin') {
      const active = selectedUser || activeStaff.find(u => u.username.toLowerCase() === username.toLowerCase());
      const userToAuth = active ? active.username : username;
      submitAuthentication(userToAuth, pin || password);
    } else {
      submitAuthentication(username, password);
    }
  };

  const handleKeypadPress = (digit: string) => {
    if (isLoading) return;
    if (pin.length < 4) {
      const nextPin = pin + digit;
      setPin(nextPin);
      setErrorMessage('');
      if (nextPin.length === 4) {
        const active = selectedUser || activeStaff[0];
        if (active) {
          setTimeout(() => {
            submitAuthentication(active.username, nextPin);
          }, 100);
        }
      }
    }
  };

  const handleKeypadBackspace = () => {
    setPin(prev => prev.slice(0, -1));
    setErrorMessage('');
  };

  const handleKeypadClear = () => {
    setPin('');
    setErrorMessage('');
  };

  // Keyboard support for hardware numpad
  useEffect(() => {
    if (authMethod !== 'pin' || isLoading) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handleKeypadPress(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleKeypadBackspace();
      } else if (e.key === 'Escape' || e.key.toLowerCase() === 'c') {
        e.preventDefault();
        handleKeypadClear();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (pin.length > 0) {
          const active = selectedUser || activeStaff[0];
          if (active) submitAuthentication(active.username, pin);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [authMethod, pin, selectedUser, activeStaff, submitAuthentication, isLoading]);

  const handleSelectStaff = (u: LoginStaff) => {
    setSelectedUser(u);
    setUsername(u.username);
    setPin('');
    setPassword('');
    setErrorMessage('');
  };

  const timeFormatted = currentTime.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  return (
    <div className="flex min-h-dvh w-full select-none flex-col items-center justify-between overflow-y-auto bg-pos-canvas px-6 py-5 text-pos-text">
      {notice && <div className="w-full shrink-0">{notice}</div>}

      <header className="flex w-full max-w-[52rem] shrink-0 items-center justify-between gap-4">
        <MaltivaLogo size="md" />
        <div className="flex items-center gap-3 text-sm text-pos-muted">
          {!isOnline && <Badge tone="warning">Offline mode</Badge>}
          <span className="tabular-nums">{timeFormatted}</span>
        </div>
      </header>

      <main className="my-auto w-full max-w-[52rem] py-5">
        <div className="pos-panel overflow-hidden">
          <fieldset disabled={isLoading} className="min-w-0">
            <div className="grid md:min-h-[31rem] md:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="min-w-0 space-y-4 p-6">
            <div>
              <h2 className="text-xl font-semibold text-pos-text">Sign in</h2>
              <p className="mt-0.5 text-sm text-pos-muted">Choose your name, then enter your PIN or password.</p>
            </div>

            {errorMessage && (
              <div role="alert" className={alertClasses('danger', 'flex items-center gap-2')}>
                <span className="flex-1">{errorMessage}</span>
                <Button variant="ghost" size="icon-compact" aria-label="Dismiss login error" onClick={() => setErrorMessage('')}>
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            )}

            <div className="-mx-2 max-h-80 space-y-1 overflow-y-auto px-2">
              {activeStaff.map(u => {
                const isSelected = selectedUser?.id === u.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectStaff(u)}
                    className={`flex w-full cursor-pointer items-center gap-3 rounded-pos-control px-3 py-2.5 text-left transition-colors duration-[var(--pos-transition-fast)] ${
                      isSelected ? 'bg-pos-selected' : 'hover:bg-pos-inset'
                    }`}
                  >
                    <Avatar name={u.name || u.username || 'U'} src={u.avatar} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-pos-text">{u.name}</span>{' '}
                      <span className="block text-xs text-pos-muted">@{u.username}</span>
                    </span>
                    {isSelected && <Check className="size-5 shrink-0 text-pos-accent" aria-hidden="true" />}
                  </button>
                );
              })}
              {activeStaff.length === 0 && (
                <p className="text-sm text-pos-muted">
                  No active staff accounts found. Provision an administrator from the server terminal (<code className="text-pos-text">npm run admin:setup</code>).
                </p>
              )}
            </div>
            </div>

            <div className="min-w-0 space-y-4 border-t border-pos-divider bg-pos-chrome p-6 md:border-l md:border-t-0">
            <SegmentedControl
              label="Sign-in method"
              size="default"
              fill
              value={authMethod}
              onChange={setAuthMethod}
              options={[
                { value: 'pin', label: 'PIN' },
                { value: 'password', label: 'Password' },
              ] as const}
            />

            {/* Form: PIN Pad Mode */}
            {authMethod === 'pin' ? (
              <form onSubmit={handleSignIn} className="space-y-3">
                <div className="flex items-center justify-center gap-4 py-2" aria-hidden="true">
                  {[0, 1, 2, 3].map(i => (
                    <span key={i} className={`size-3 rounded-full transition-[background-color,transform] duration-[var(--pos-transition-fast)] ease-pos ${pin.length > i ? 'scale-110 bg-pos-accent' : 'bg-pos-strong'}`} />
                  ))}
                </div>

                {/* Number pad */}
                <Keypad
                  onPress={key => key === 'Clear' ? handleKeypadClear() : key === 'Backspace' ? handleKeypadBackspace() : handleKeypadPress(key)}
                  bottomRow={[{ value: 'Clear', label: 'C', ariaLabel: 'Clear PIN', secondary: true }, { value: '0' }, backspaceKey('Delete digit')]}
                />

                {/* Primary Button */}
                <Button variant="primary" size="checkout"
                  type="submit"
                  disabled={isLoading}
                  className="w-full"
                >
                  {isLoading ? (
                    <span>Verifying...</span>
                  ) : (
                    <span>Sign in</span>
                  )}
                </Button>
                <p className="text-xs text-pos-muted text-center">
                  A PIN opens the till. Managers and admins use a password.
                </p>
              </form>
            ) : (
              /* Form: Password Mode */
              <form onSubmit={handleSignIn} className="space-y-3">
                <div>
                  <label htmlFor="loginscreen-field-1" className="pos-label">Username</label>
                  <div className="relative">
                    <Input id="loginscreen-field-1"
                      type="text"
                      autoComplete="username"
                      required
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      placeholder="Username"
                      className="w-full"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="pos-label">Password / PIN</label>
                    <span className="mb-1.5 text-xs text-pos-muted">Contact Admin for PIN reset</span>
                  </div>
                  <div className="relative">
                    <Input
                      id="login-password" type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="Enter password or PIN"
                      className="w-full pr-12"
                    />
                    <Button variant="ghost" size="icon"
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-0 top-1/2 -translate-y-1/2"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </Button>
                  </div>
                </div>

                <Button variant="primary" size="checkout"
                  type="submit"
                  disabled={isLoading}
                  className="w-full"
                >
                  {isLoading ? (
                    <span>Verifying...</span>
                  ) : (
                    <span>Sign in</span>
                  )}
                </Button>
              </form>
            )}

            </div>
            </div>
          </fieldset>
        </div>
      </main>

      <footer className="flex w-full max-w-[52rem] shrink-0 items-center justify-between text-xs text-pos-muted">
        <span>Phase 3 DHA, Lahore</span>
        <span>Version {__APP_VERSION__}</span>
      </footer>
    </div>
  );
};
