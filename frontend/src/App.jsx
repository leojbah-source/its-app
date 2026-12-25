import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { ParentAuthProvider, useParentAuth } from './context/ParentAuthContext';
import { JudgeAuthProvider, useJudgeAuth } from './context/JudgeAuthContext';
import { PwaAuthProvider, usePwaAuth } from './context/PwaAuthContext';
import ProtectedRoute from './components/auth/ProtectedRoute';
import PortalClosedOverlay from './components/PortalClosedOverlay';

// Admin pages
import Login from './pages/Login';
import YearConfig from './pages/YearConfig';
import Events from './pages/Events';
import Registrations from './pages/Registrations';
import ImportRegistrations from './pages/ImportRegistrations';
import Security from './pages/Security';
import Lists from './pages/Lists';
import Consolidation from './pages/Consolidation';
import Schedule from './pages/Schedule';
import EventDay from './pages/EventDay';
import TeamEventDay from './pages/TeamEventDay';
import LiveProgress from './pages/LiveProgress';
import Judges from './pages/Judges';
import Assignment from './pages/judging/Assignment';
import Results from './pages/judging/Results';
import WinnersPoster from './pages/judging/WinnersPoster';
import AwardsPoster from './pages/AwardsPoster';
import FinaleDistribution from './pages/FinaleDistribution';
import MediaResults from './pages/judging/MediaResults';
import Videography from './pages/judging/Videography';
import ResultSheet from './pages/judging/ResultSheet';
import JudgeCertificatesPrint from './pages/judging/JudgeCertificatesPrint';
import JudgeInvite from './pages/judging/JudgeInvite';
import JudgeInvitePublic from './pages/judging/JudgeInvitePublic';
import McPortal from './pages/mc/McPortal';
import TimerPortal from './pages/timer/TimerPortal';
import StageDisplay from './pages/timer/StageDisplay';
import Awards from './pages/Awards';
import Notices from './pages/Notices';
import Finance from './pages/Finance';
import Payments from './pages/Payments';
import Users from './pages/Users';
import CertificatesPrint from './pages/CertificatesPrint';
import JudgeReview from './pages/JudgeReview';
import JudgePerformance from './pages/JudgePerformance';
import Welcome from './pages/Welcome';

// Parent registration portal pages
import Landing from './pages/register/Landing';
import SignupPage from './pages/register/Signup';
import LoginPage from './pages/register/Login';
import ForgotPassword from './pages/register/ForgotPassword';
import ResetPassword from './pages/register/ResetPassword';
import Dashboard from './pages/register/Dashboard';
import ParticipantAdd from './pages/register/ParticipantAdd';
import ParticipantDetail from './pages/register/ParticipantDetail';
import TeamRegister from './pages/register/TeamRegister';
import JudgeLogin from './pages/judge/JudgeLogin';
import JudgeApp from './pages/judge/JudgeApp';

// Participant / public PWA pages
import PublicBoard from './pages/pwa/PublicBoard';
import PwaLogin from './pages/pwa/PwaLogin';
import MyPortal from './pages/pwa/MyPortal';
import LivePage from './pages/pwa/LivePage';

// Organiser roles (everyone except the scoped Registrar/Accountant and the
// day-of MC/Timer roles).
const ORG = ['SuperAdmin', 'Coordinator', 'Chairman'];

/** Sends each staff role to its home screen (scoped roles skip Year Setup). */
function AdminIndex() {
  const { user } = useAuth();
  const home = user?.role === 'MC' ? '/mc'
    : user?.role === 'Timer' ? '/timer'
    : '/admin/welcome';
  return <Navigate to={home} replace />;
}

/** Redirects unauthenticated parents to the portal login. */
function ParentRoute({ children }) {
  const { isAuthenticated } = useParentAuth();
  if (!isAuthenticated) return <Navigate to="/register/login" replace />;
  return children;
}

function JudgeRoute({ children }) {
  const { isAuthenticated } = useJudgeAuth();
  if (!isAuthenticated) return <Navigate to="/judge/login" replace />;
  return children;
}

function PwaRoute({ children }) {
  const { isAuthenticated } = usePwaAuth();
  if (!isAuthenticated) return <Navigate to="/pwa/login" replace />;
  return children;
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <ParentAuthProvider>
          <JudgeAuthProvider>
          <PwaAuthProvider>
          <BrowserRouter>
            <PortalClosedOverlay />
            <Routes>
              {/* ── Admin routes ─────────────────────────────────────────── */}
              <Route path="/admin/login" element={<Login />} />
              <Route
                path="/admin/config/year"
                element={<ProtectedRoute allowedRoles={ORG}><YearConfig /></ProtectedRoute>}
              />
              <Route
                path="/admin/events"
                element={<ProtectedRoute allowedRoles={ORG}><Events /></ProtectedRoute>}
              />
              <Route
                path="/admin/registrations"
                element={<ProtectedRoute allowedRoles={[...ORG, 'Admin', 'Registrar']}><Registrations /></ProtectedRoute>}
              />
              <Route
                path="/admin/import"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Coordinator', 'Registrar']}><ImportRegistrations /></ProtectedRoute>}
              />
              <Route
                path="/admin/security"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><Security /></ProtectedRoute>}
              />
              <Route
                path="/admin/lists"
                element={<ProtectedRoute allowedRoles={ORG}><Lists /></ProtectedRoute>}
              />
              <Route
                path="/admin/consolidation"
                element={<ProtectedRoute allowedRoles={ORG}><Consolidation /></ProtectedRoute>}
              />
              <Route
                path="/admin/schedule"
                element={<ProtectedRoute allowedRoles={[...ORG, 'EventStaff']}><Schedule /></ProtectedRoute>}
              />
              <Route
                path="/admin/event-day"
                element={<ProtectedRoute allowedRoles={[...ORG, 'Admin', 'EventStaff']}><EventDay /></ProtectedRoute>}
              />
              <Route
                path="/admin/team-event-day"
                element={<ProtectedRoute allowedRoles={[...ORG, 'Admin', 'EventStaff']}><TeamEventDay /></ProtectedRoute>}
              />
              <Route
                path="/admin/live"
                element={<ProtectedRoute allowedRoles={[...ORG, 'Admin', 'Registrar', 'Accountant', 'Media', 'EventStaff', 'Viewer']}><LiveProgress /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/judges"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><Judges /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/judge-invite"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><JudgeInvite /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/assignment"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Admin', 'Chairman']}><Assignment /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/results"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><Results /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/results/print/:eventId/:ageGroupId"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman', 'Media']}><ResultSheet /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/winners/:eventId/:groupId"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman', 'Media']}><WinnersPoster /></ProtectedRoute>}
              />
              <Route
                path="/admin/awards/poster"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><AwardsPoster /></ProtectedRoute>}
              />
              <Route
                path="/admin/finale-distribution"
                element={<ProtectedRoute allowedRoles={[...ORG, 'Admin', 'Registrar', 'Accountant', 'Media', 'EventStaff', 'Viewer']}><FinaleDistribution /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/judge-certificates/:eventId"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><JudgeCertificatesPrint /></ProtectedRoute>}
              />
              <Route
                path="/admin/media"
                element={<ProtectedRoute allowedRoles={['Media', 'SuperAdmin', 'Chairman']}><MediaResults /></ProtectedRoute>}
              />
              <Route
                path="/admin/video"
                element={<ProtectedRoute allowedRoles={['Media', 'SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Viewer']}><Videography /></ProtectedRoute>}
              />
              <Route
                path="/mc"
                element={<ProtectedRoute allowedRoles={['MC', 'SuperAdmin', 'Chairman']}><McPortal /></ProtectedRoute>}
              />
              <Route
                path="/timer"
                element={<ProtectedRoute allowedRoles={['Timer', 'SuperAdmin', 'Chairman']}><TimerPortal /></ProtectedRoute>}
              />
              <Route path="/timer/stage" element={<StageDisplay />} />
              <Route path="/invite/judges" element={<JudgeInvitePublic />} />
              <Route
                path="/admin/awards"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><Awards /></ProtectedRoute>}
              />
              <Route
                path="/admin/awards/certificates"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><CertificatesPrint /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/judge-review"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><JudgeReview /></ProtectedRoute>}
              />
              <Route
                path="/admin/judging/judge-performance"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><JudgePerformance /></ProtectedRoute>}
              />
              <Route
                path="/admin/notices"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Chairman']}><Notices /></ProtectedRoute>}
              />
              <Route
                path="/admin/finance"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Coordinator', 'Chairman', 'Viewer', 'Accountant']}><Finance /></ProtectedRoute>}
              />
              <Route
                path="/admin/payments"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Coordinator', 'Chairman', 'Accountant']}><Payments /></ProtectedRoute>}
              />
              <Route
                path="/admin/users"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Admin']}><Users /></ProtectedRoute>}
              />
              <Route path="/admin/judges" element={<Navigate to="/admin/judging/judges" replace />} />
              <Route
                path="/admin/welcome"
                element={<ProtectedRoute allowedRoles={['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Registrar', 'Accountant', 'Media', 'EventStaff', 'Viewer']}><Welcome /></ProtectedRoute>}
              />
              <Route path="/admin" element={<ProtectedRoute><AdminIndex /></ProtectedRoute>} />

              {/* ── Parent registration portal ───────────────────────────── */}
              <Route path="/register" element={<Landing />} />
              <Route path="/register/login" element={<LoginPage />} />
              <Route path="/register/signup" element={<SignupPage />} />
              <Route path="/register/forgot" element={<ForgotPassword />} />
              <Route path="/register/reset" element={<ResetPassword />} />
              <Route
                path="/register/dashboard"
                element={<ParentRoute><Dashboard /></ParentRoute>}
              />
              <Route
                path="/register/add"
                element={<ParentRoute><ParticipantAdd /></ParentRoute>}
              />
              <Route
                path="/register/participant/:id"
                element={<ParentRoute><ParticipantDetail /></ParentRoute>}
              />
              <Route
                path="/register/team"
                element={<ParentRoute><TeamRegister /></ParentRoute>}
              />

              {/* ── Judge scoring portal ─────────────────────────────────── */}
              <Route path="/judge/login" element={<JudgeLogin />} />
              <Route path="/judge" element={<JudgeRoute><JudgeApp /></JudgeRoute>} />

              {/* ── Participant / public PWA ─────────────────────────────── */}
              <Route path="/pwa" element={<PublicBoard />} />
              <Route path="/live" element={<LivePage />} />
              <Route path="/pwa/login" element={<PwaLogin />} />
              <Route path="/pwa/me" element={<PwaRoute><MyPortal /></PwaRoute>} />

              {/* ── Fallback ─────────────────────────────────────────────── */}
              <Route path="*" element={<Navigate to="/admin/login" replace />} />
            </Routes>
          </BrowserRouter>
          </PwaAuthProvider>
          </JudgeAuthProvider>
        </ParentAuthProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
